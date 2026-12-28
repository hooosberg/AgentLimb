/**
 * AgentLimb debugger manager
 *
 * Persistent per-tab CDP session with:
 *   - in-flight attach de-duplication & cached focus-emulation state (0 redundant CDP calls)
 *   - background-tab control (Emulation.setFocusEmulationEnabled + auto-mute)
 *   - native JS dialog trap (auto-unblocks beforeunload; captures alert/confirm/prompt)
 *   - 1:1 CSS viewport scale fast screenshots (eliminates 4x Retina pixel bloat & 2x coordinate skew)
 *   - console + network capture with on-demand response body lookup
 */

const PROTOCOL_VERSION = '1.3';
const DEFAULT_COMMAND_TIMEOUT_MS = 10000;
const MAX_BUFFER = 200;
const MAX_BASE64_CHARS = 1_200_000; // ~900KB binary

export function createDebuggerManager() {
  /** @type {Map<number, {attached: boolean, attaching: Promise<void>|null, enabled: Set<string>, muted: boolean|null, focusEmulated: boolean, openDialog: object|null}>} */
  const tabs = new Map();
  const consoleBuffers = new Map(); // tabId -> ring array
  const networkBuffers = new Map(); // tabId -> ring array

  function entry(tabId) {
    let e = tabs.get(tabId);
    if (!e) {
      e = {
        attached: false,
        attaching: null,
        enabled: new Set(),
        muted: null,
        focusEmulated: false,
        openDialog: null,
        dpr: null,
      };
      tabs.set(tabId, e);
    }
    return e;
  }

  function pushBuffer(map, tabId, item) {
    let buf = map.get(tabId);
    if (!buf) {
      buf = [];
      map.set(tabId, buf);
    }
    buf.push(item);
    if (buf.length > MAX_BUFFER) buf.shift();
  }

  // ── attach lifecycle ───────────────────────────────────────────────────────
  async function rawAttach(tabId) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`debugger attach timed out on tab ${tabId} (DevTools open?)`)), 8000);
      try {
        chrome.debugger.attach({ tabId }, PROTOCOL_VERSION, () => {
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err) {
            if (/Another debugger/i.test(err.message || '')) {
              reject(new Error('Another debugger is attached to this tab (DevTools?). Close it and retry.'));
            } else {
              reject(new Error(err.message));
            }
          } else {
            resolve();
          }
        });
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async function attach(tabId) {
    const e = entry(tabId);
    if (e.attached) return;
    if (e.attaching) return e.attaching;

    const promise = (async () => {
      await rawAttach(tabId);
      e.attached = true;
      e.focusEmulated = false;
      registerEventsOnce();
      await Promise.all([
        send(tabId, 'Page.enable', {}, 5000).catch(() => {}),
        send(tabId, 'Runtime.enable', {}, 5000).catch(() => {}),
        send(tabId, 'Network.enable', { maxPostDataSize: 65536 }, 5000).catch(() => {}),
      ]);
    })().finally(() => {
      e.attaching = null;
    });

    e.attaching = promise;
    return promise;
  }

  function isAttached(tabId) {
    return tabs.get(tabId)?.attached === true;
  }

  function detach(tabId) {
    const e = tabs.get(tabId);
    if (!e?.attached) return Promise.resolve();
    e.attached = false;
    e.focusEmulated = false;
    e.openDialog = null;
    restoreMute(tabId);
    return new Promise((resolve) => {
      try {
        chrome.debugger.detach({ tabId }, () => resolve());
      } catch (_) {
        resolve();
      }
    });
  }

  let eventsRegistered = false;
  function registerEventsOnce() {
    if (eventsRegistered) return;
    eventsRegistered = true;
    chrome.debugger.onDetach.addListener((source) => {
      const e = tabs.get(source.tabId);
      if (e) {
        e.attached = false;
        e.focusEmulated = false;
        e.openDialog = null;
        e.enabled.clear();
      }
    });
    chrome.debugger.onEvent.addListener((source, method, params) => {
      const tabId = source.tabId;
      if (method === 'Page.javascriptDialogOpening') {
        const dialog = {
          type: params?.type || 'alert',
          message: String(params?.message || '').slice(0, 500),
          defaultPrompt: params?.defaultPrompt || '',
          url: params?.url || '',
          at: new Date().toISOString(),
        };
        const e = entry(tabId);
        // Never allow `beforeunload` to freeze background navigation or tab_close for 65s.
        if (dialog.type === 'beforeunload') {
          e.openDialog = null;
          rawSend(tabId, 'Page.handleJavaScriptDialog', { accept: true }, 2000).catch(() => {});
        } else {
          e.openDialog = dialog;
        }
      } else if (method === 'Page.javascriptDialogClosed') {
        const e = tabs.get(tabId);
        if (e) e.openDialog = null;
      } else if (method === 'Runtime.consoleAPICalled') {
        const args = (params.args || []).map((a) =>
          a.value !== undefined ? String(a.value).slice(0, 500)
            : a.description !== undefined ? a.description
              : a.type);
        pushBuffer(consoleBuffers, tabId, {
          level: params.type || 'log',
          text: args.join(' '),
          ts: params.timestamp ? new Date(params.timestamp).toISOString() : new Date().toISOString(),
        });
      } else if (method === 'Runtime.exceptionThrown') {
        const d = params.exceptionDetails || {};
        pushBuffer(consoleBuffers, tabId, {
          level: 'error',
          text: (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception',
          ts: new Date().toISOString(),
        });
      } else if (method === 'Network.requestWillBeSent') {
        const postData = params.request?.postData;
        pushBuffer(networkBuffers, tabId, {
          requestId: params.requestId,
          url: (params.request && params.request.url) || '',
          method: (params.request && params.request.method) || 'GET',
          type: params.type || '',
          ...(typeof postData === 'string' && postData.length ? { postData: postData.slice(0, 1024) } : {}),
          ts: new Date().toISOString(),
        });
      } else if (method === 'Network.responseReceived') {
        const buf = networkBuffers.get(tabId);
        if (buf) {
          for (let i = buf.length - 1; i >= 0; i--) {
            if (buf[i].requestId === params.requestId) {
              buf[i].status = params.response && params.response.status;
              buf[i].mimeType = params.response && params.response.mimeType;
              break;
            }
          }
        }
      } else if (method === 'Network.loadingFailed') {
        const buf = networkBuffers.get(tabId);
        if (buf) {
          for (let i = buf.length - 1; i >= 0; i--) {
            if (buf[i].requestId === params.requestId) {
              buf[i].failed = params.errorText || 'failed';
              break;
            }
          }
        }
      } else if (method === 'Page.frameNavigated') {
        const frame = params && params.frame;
        if (frame && !frame.parentId && frame.url) {
          let host = '';
          try { host = new URL(frame.url).host; } catch (_) { host = ''; }
          const e = entry(tabId);
          if (host && e.lastHost && e.lastHost !== host) {
            consoleBuffers.delete(tabId);
            networkBuffers.delete(tabId);
          }
          if (host) e.lastHost = host;
        }
      }
    });
  }

  // ── command ────────────────────────────────────────────────────────────────
  function rawSend(tabId, method, params = {}, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      try {
        chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(`${method}: ${err.message}`));
          else resolve(result);
        });
      } catch (error) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async function send(tabId, method, params = {}, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) {
    await attach(tabId);
    try {
      return await rawSend(tabId, method, params, timeoutMs);
    } catch (error) {
      if (/not attached|detached while handling|No target with given id/i.test(error?.message || '')) {
        const e = entry(tabId);
        e.attached = false;
        e.focusEmulated = false;
        e.enabled.clear();
        await attach(tabId);
        return rawSend(tabId, method, params, timeoutMs);
      }
      throw error;
    }
  }

  // ── focus emulation (cached per tab to avoid redundant CDP round-trips) ────
  async function setFocusEmulation(tabId, on) {
    const target = Boolean(on);
    const e = entry(tabId);
    if (e.attached && e.focusEmulated === target) return;
    await send(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: target })
      .then(() => { e.focusEmulated = target; })
      .catch(() => {});
  }

  async function muteForControl(tabId) {
    const e = entry(tabId);
    if (e.muted !== null) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      e.muted = tab.mutedInfo?.muted === true;
      if (!e.muted) await chrome.tabs.update(tabId, { muted: true });
    } catch (_) {
      e.muted = null;
    }
  }

  function restoreMute(tabId) {
    const e = tabs.get(tabId);
    if (e && e.muted === false) {
      chrome.tabs.update(tabId, { muted: false }).catch(() => {});
    }
    if (e) e.muted = null;
  }

  // ── native JS dialog inspection & handling ─────────────────────────────────
  function getOpenDialog(tabId) {
    return tabs.get(tabId)?.openDialog || null;
  }

  async function handleDialog(tabId, { accept = true, promptText } = {}) {
    const e = entry(tabId);
    const current = e.openDialog;
    const params = { accept: accept !== false };
    if (typeof promptText === 'string') params.promptText = promptText;
    await send(tabId, 'Page.handleJavaScriptDialog', params, 4000);
    e.openDialog = null;
    return { ok: true, handled: current || { type: 'dialog' }, accepted: params.accept };
  }

  // ── 1:1 CSS viewport fast screenshot with adaptive quality ─────────────────
  async function getDevicePixelRatio(tabId) {
    const e = entry(tabId);
    if (typeof e.dpr === 'number' && e.dpr > 0) return e.dpr;
    const res = await send(tabId, 'Runtime.evaluate', {
      expression: 'Number(window.devicePixelRatio) || 1',
      returnByValue: true,
    }, 2000).catch(() => null);
    const val = Number(res?.result?.value);
    if (Number.isFinite(val) && val > 0) {
      e.dpr = val;
      return val;
    }
    return 1;
  }

  async function screenshot(tabId, { format = 'jpeg', fullPage = false, quality = 65, maxBase64 = MAX_BASE64_CHARS } = {}) {
    await attach(tabId);
    let viewport = null;
    let clip;
    if (!fullPage) {
      const [metrics, dpr] = await Promise.all([
        send(tabId, 'Page.getLayoutMetrics', {}, 3000).catch(() => null),
        getDevicePixelRatio(tabId),
      ]);
      const vp = metrics?.cssVisualViewport || metrics?.cssLayoutViewport;
      const w = Math.round(Number(vp?.clientWidth || 0));
      const h = Math.round(Number(vp?.clientHeight || 0));
      if (w > 0 && h > 0) {
        const pageX = Number(vp?.pageX || 0);
        const pageY = Number(vp?.pageY || 0);
        // Chromium multiplies clip dimensions by (clip.scale * deviceScaleFactor).
        // Passing scale = 1 / dpr outputs exact 1:1 CSS pixel dimensions (75% fewer
        // pixels on 2x Retina, and 1 image pixel === 1 computer(x, y) CSS pixel).
        const clipScale = dpr > 1 ? +(1 / dpr).toFixed(4) : 1;
        clip = { x: pageX, y: pageY, width: w, height: h, scale: clipScale };
        viewport = {
          width: w,
          height: h,
          scrollX: Math.round(pageX),
          scrollY: Math.round(pageY),
          scale: 1,
          devicePixelRatio: dpr,
        };
      }
    }

    let q = quality;
    const captureOnce = (qual) => send(tabId, 'Page.captureScreenshot', {
      format,
      quality: format === 'jpeg' ? qual : undefined,
      captureBeyondViewport: fullPage === true,
      ...(clip ? { clip } : {}),
    });

    let shot = await captureOnce(q);
    if (format === 'jpeg') {
      let guard = 0;
      while (shot?.data && shot.data.length > maxBase64 && q > 10 && guard++ < 8) {
        q = Math.max(10, q - 18);
        shot = await captureOnce(q);
      }
    }
    return { data: shot?.data, format, quality: q, ...(viewport ? { viewport } : {}) };
  }

  // ── buffers ────────────────────────────────────────────────────────────────
  function readConsole(tabId, { limit = 50, level = 'all' } = {}) {
    let items = consoleBuffers.get(tabId) || [];
    if (level !== 'all') items = items.filter((i) => i.level === level);
    return items.slice(-limit);
  }

  function readNetwork(tabId, { limit = 50, urlFilter } = {}) {
    let items = networkBuffers.get(tabId) || [];
    if (urlFilter) items = items.filter((i) => i.url.includes(urlFilter));
    return items.slice(-limit);
  }

  async function readNetworkBody(tabId, requestId, maxChars = 8192) {
    const items = networkBuffers.get(tabId) || [];
    const entryMeta = items.find((i) => i.requestId === requestId) || { requestId };
    const res = await send(tabId, 'Network.getResponseBody', { requestId }, 5000);
    const rawBody = String(res?.body || '');
    const truncated = rawBody.length > maxChars;
    return {
      ...entryMeta,
      base64Encoded: Boolean(res?.base64Encoded),
      body: truncated ? `${rawBody.slice(0, maxChars)}...(truncated)` : rawBody,
      truncated,
    };
  }

  function status() {
    const attached = [];
    for (const [tabId, e] of tabs) if (e.attached) attached.push(tabId);
    return { attachedTabs: attached };
  }

  return {
    attach,
    detach,
    send,
    isAttached,
    setFocusEmulation,
    muteForControl,
    restoreMute,
    getOpenDialog,
    handleDialog,
    screenshot,
    readConsole,
    readNetwork,
    readNetworkBody,
    status,
  };
}
