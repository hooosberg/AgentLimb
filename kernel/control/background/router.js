/**
 * AgentLimb tool router
 *
 * Executes HOST_TOOLS against Chrome. Design goals (aligned with modern
 * agent-browser toolsets):
 *   - refs come from the always-present a11y content script (no per-call injection)
 *   - pointer/keyboard actions go through CDP on a PERSISTENT debugger session
 *   - background tabs are driven with focus emulation instead of focus stealing
 *   - batch actions run in one round trip
 */

import { computeStateDelta } from '../../shared/state-delta.js';
import { classifyAgentLimbFault } from '../../shared/fault-layer.js';

const KEY_MAP = {
  enter: { key: 'Enter', code: 'Enter', vk: 13 },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  meta: { key: 'Meta', code: 'MetaLeft', vk: 91 },
  cmd: { key: 'Meta', code: 'MetaLeft', vk: 91 },
  ctrl: { key: 'Control', code: 'ControlLeft', vk: 17 },
  control: { key: 'Control', code: 'ControlLeft', vk: 17 },
  alt: { key: 'Alt', code: 'AltLeft', vk: 18 },
  shift: { key: 'Shift', code: 'ShiftLeft', vk: 16 },
};
for (let i = 1; i <= 12; i++) KEY_MAP[`f${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };
for (let c = 97; c <= 122; c++) {
  const ch = String.fromCharCode(c);
  const up = ch.toUpperCase();
  KEY_MAP[ch] = { key: ch, code: `Key${up}`, vk: c - 32 };
  KEY_MAP[up] = { key: up, code: `Key${up}`, vk: c - 32 };
}
for (let d = 0; d <= 9; d++) KEY_MAP[String(d)] = { key: String(d), code: `Digit${d}`, vk: 48 + d };

const INJECTABLE = /^(https?|file):/i;
const RESTRICTED_GALLERY = /^https:\/\/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore)(?:\/|$)/i;

export function createRouter({ debugger: dbg, indicator, marker = null, pageMessageTimeoutMs = 8000, loadAxScript = null, stateSettleMs = 40 }) {
  /** Tabs currently being driven by an agent (for the in-page indicator). */
  const driving = new Set();
  /** Tabs created or navigated in this session (not stale pre-reload tabs). */
  const freshSessionTabs = new Set();
  /** Fallback CDP isolated worlds for pre-reload tabs that lack static content scripts. */
  const isolatedWorlds = new Map();
  let axScriptPromise = null;
  /** Latched when a fresh complete http(s) tab refuses content-script messaging (Chrome "On click" mode). */
  let suspectedSiteAccessRestricted = false;
  /**
   * The tab the agent is working on. Calls without a tabId stick to it instead of
   * following whatever tab the user happens to be looking at, so switching to
   * another tab (a video, a chat…) never redirects the agent's next action.
   *
   * When multiple concurrent sessions/channels share the same browser, each
   * channelKey (bridge port) tracks its own sticky tab so omitted tabIds never
   * cross-talk onto another agent's tab.
   */
  let agentTabId = null;
  const channelAgentTabs = new Map();

  // ── helpers ────────────────────────────────────────────────────────────────
  async function resolveTab(tabId, channelKey = null) {
    if (tabId != null) {
      let tab;
      try {
        tab = await chrome.tabs.get(tabId);
      } catch (_) {
        throw new Error(`tab ${tabId} not found`);
      }
      // A tab created microseconds ago reports url:'' until the navigation
      // commits. Waiting here makes every tool usable right after tab_new.
      if (!tab.url) tab = (await waitForTabUrl(tabId, { timeoutMs: 4000 })) || tab;
      return claim(tab, channelKey);
    }
    if (channelKey != null && channelAgentTabs.has(channelKey)) {
      const ownId = channelAgentTabs.get(channelKey);
      const stickyOwn = await chrome.tabs.get(ownId).catch(() => null);
      if (stickyOwn) return claim(stickyOwn, channelKey);
      channelAgentTabs.delete(channelKey);
    }
    if (agentTabId != null) {
      const sticky = await chrome.tabs.get(agentTabId).catch(() => null);
      if (sticky) return claim(sticky, channelKey);
      agentTabId = null; // closed: fall back to what the user is looking at
    }
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active) {
      const [any] = await chrome.tabs.query({ active: true });
      if (!any) throw new Error('no active tab available');
      return claim(any, channelKey);
    }
    return claim(active, channelKey);
  }

  /** Remember the agent's tab and show it on the tab strip (cosmetic, never throws). */
  function claim(tab, channelKey = null) {
    agentTabId = tab.id;
    if (channelKey != null) channelAgentTabs.set(channelKey, tab.id);
    if (marker) void marker.mark(tab);
    return tab;
  }

  /** Poll until a tab has a committed URL (or give up after timeoutMs). */
  async function waitForTabUrl(tabId, { timeoutMs = 3000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let tab = await chrome.tabs.get(tabId).catch(() => null);
    while (tab && !tab.url && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      tab = await chrome.tabs.get(tabId).catch(() => null);
    }
    return tab;
  }

  function assertInjectable(tab) {
    if (!INJECTABLE.test(tab.url || '')) {
      throw new Error(`tab is not an http(s)/file page: ${tab.url || '(still initializing — retry in a moment)'}`);
    }
    if (RESTRICTED_GALLERY.test(tab.url || '')) {
      throw new Error(`Chrome Web Store extensions gallery cannot be scripted: ${tab.url}`);
    }
  }

  function isTransientDisconnectError(err) {
    const msg = String(err?.message || err || '');
    return /receiving end does not exist|could not establish connection|message port closed|back\/forward cache/i.test(msg);
  }

  async function hasHostPermission(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') {
        if (typeof chrome?.extension?.isAllowedFileSchemeAccess !== 'function') return true;
        return await new Promise((resolve) => {
          try {
            const maybe = chrome.extension.isAllowedFileSchemeAccess((ok) => resolve(ok !== false));
            if (maybe && typeof maybe.then === 'function') maybe.then((ok) => resolve(ok !== false), () => resolve(true));
          } catch (_) {
            resolve(true);
          }
        });
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
      if (typeof chrome?.permissions?.contains !== 'function') return true;
      return await chrome.permissions.contains({ origins: [`${parsed.origin}/*`] });
    } catch (_) {
      return true;
    }
  }

  async function getAxScriptSource() {
    if (!axScriptPromise) {
      axScriptPromise = (async () => {
        if (typeof loadAxScript === 'function') return String(await loadAxScript());
        if (typeof chrome?.runtime?.getURL === 'function' && typeof fetch === 'function') {
          const res = await fetch(chrome.runtime.getURL('kernel/control/content/a11y-tree.js'));
          if (!res.ok) throw new Error(`failed to load a11y-tree.js (${res.status})`);
          return await res.text();
        }
        throw new Error('a11y-tree.js loader unavailable');
      })().catch((err) => {
        axScriptPromise = null;
        throw err;
      });
    }
    return axScriptPromise;
  }

  async function getOrCreateIsolatedContext(tab, timeoutMs) {
    const cached = isolatedWorlds.get(tab.id);
    if (cached && cached.url === (tab.url || '')) return cached.contextId;
    const stepTimeout = Math.max(500, Math.min(timeoutMs, 5000));
    const frameTree = await dbg.send(tab.id, 'Page.getFrameTree', {}, stepTimeout);
    const frameId = frameTree?.frameTree?.frame?.id;
    if (!frameId) throw new Error('missing main frame id');
    const world = await dbg.send(
      tab.id,
      'Page.createIsolatedWorld',
      { frameId, worldName: 'agentlimb-ax', grantUniveralAccess: false },
      stepTimeout,
    );
    const contextId = world?.executionContextId;
    if (!contextId) throw new Error('failed to create isolated world');
    const src = await getAxScriptSource();
    const injectRes = await dbg.send(
      tab.id,
      'Runtime.evaluate',
      { contextId, expression: src, returnByValue: false, awaitPromise: false },
      stepTimeout,
    );
    if (injectRes?.exceptionDetails) {
      throw new Error(injectRes.exceptionDetails.exception?.description || injectRes.exceptionDetails.text || 'failed to inject a11y script');
    }
    isolatedWorlds.set(tab.id, { contextId, url: tab.url || '' });
    return contextId;
  }

  async function fallbackPageMessageViaDebugger(tab, message, timeoutMs) {
    for (let pass = 0; pass < 2; pass += 1) {
      const contextId = await getOrCreateIsolatedContext(tab, timeoutMs);
      try {
        const evalRes = await dbg.send(
          tab.id,
          'Runtime.evaluate',
          {
            contextId,
            expression: `window.__agentlimbDispatch(${JSON.stringify(message)})`,
            returnByValue: true,
            awaitPromise: true,
          },
          Math.max(500, timeoutMs),
        );
        if (evalRes?.exceptionDetails) {
          throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'isolated world eval threw');
        }
        const value = evalRes?.result?.value;
        if (!value) throw new Error('isolated world content script did not respond');
        return value;
      } catch (err) {
        isolatedWorlds.delete(tab.id);
        if (pass === 0 && /cannot find context|execution context was destroyed/i.test(String(err?.message || err || ''))) {
          continue;
        }
        throw err;
      }
    }
  }

  async function sendPageOnce(tabId, message, ms) {
    let timer;
    try {
      const response = await Promise.race([
        chrome.tabs.sendMessage(tabId, message, { frameId: 0 }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`pageMessage(${message?.type || 'unknown'}) timed out after ${ms}ms on tab ${tabId}`)),
            ms,
          );
        }),
      ]);
      if (!response) throw new Error('content script did not respond (page still loading?)');
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  function formatUnreachableError(tab, err, isFreshTab) {
    const origin = (() => {
      try { return new URL(tab.url).origin; } catch (_) { return tab.url || 'this site'; }
    })();
    if (isFreshTab) {
      return `content script blocked on fresh tab ${tab.id} (${origin}) — Chrome Site access for AgentLimb is likely set to "On click" (open chrome://extensions -> AgentLimb -> Details -> Site access -> set to "On all sites" and reload), or the page restricts extensions. (Note: javascript_eval via debugger may still work.)`;
    }
    return `content script unreachable on tab ${tab.id} (${tab.url || 'unknown'}) — either Chrome Site access for AgentLimb is set to "On click" (open chrome://extensions -> AgentLimb -> Details -> Site access -> "On all sites"), or the tab was open before extension reload (reload via navigate) (${err.message})`;
  }

  async function wakeOrWaitTab(tabObj, remainingMs) {
    if (tabObj.discarded && typeof chrome.tabs.reload === 'function') {
      await chrome.tabs.reload(tabObj.id);
      freshSessionTabs.add(tabObj.id);
      await waitForTabLoad(tabObj.id, Math.max(1000, Math.min(remainingMs, 12000)), {
        expectNewLoad: true,
        previousUrl: tabObj.url || '',
      });
      return true;
    }
    if (tabObj.status === 'loading') {
      await waitForTabLoad(tabObj.id, Math.max(300, Math.min(remainingMs, 8000)));
      return true;
    }
    return false;
  }

  async function pageMessage(tab, message, timeoutMs = pageMessageTimeoutMs) {
    const deadline = Date.now() + timeoutMs;
    await wakeOrWaitTab(tab, timeoutMs);

    const backoffs = [150, 350, 600];
    for (let attempt = 0; attempt <= backoffs.length; attempt += 1) {
      const remaining = Math.max(50, deadline - Date.now());
      try {
        const res = await sendPageOnce(tab.id, message, remaining);
        suspectedSiteAccessRestricted = false;
        return res;
      } catch (err) {
        if (!isTransientDisconnectError(err)) throw err;
        if (attempt === 0 && !(await hasHostPermission(tab.url))) {
          if (/^file:/i.test(tab.url || '')) {
            throw new Error('file:// access withheld — open chrome://extensions -> AgentLimb -> Details and enable "Allow access to file URLs"');
          }
          suspectedSiteAccessRestricted = true;
          const origin = (() => { try { return new URL(tab.url).origin; } catch (_) { return tab.url || 'this site'; } })();
          throw new Error(
            `host permission withheld for ${origin} — open chrome://extensions -> AgentLimb -> Details -> Site access and set it to "On all sites" (currently restricted / On click)`,
          );
        }
        const fresh = await chrome.tabs.get(tab.id).catch(() => null);
        if (!fresh) throw new Error(`tab ${tab.id} not found`);
        assertInjectable(fresh);
        const isFreshComplete = freshSessionTabs.has(fresh.id) && fresh.status === 'complete' && !fresh.discarded;
        if (isFreshComplete && attempt >= 1) {
          suspectedSiteAccessRestricted = true;
          throw new Error(formatUnreachableError(fresh, err, true));
        }
        if (!isFreshComplete && fresh.status === 'complete' && !fresh.discarded && !suspectedSiteAccessRestricted && typeof dbg?.send === 'function') {
          try {
            return await fallbackPageMessageViaDebugger(fresh, message, Math.max(500, deadline - Date.now()));
          } catch (_) {
            // Fall through to standard retry / diagnostic error if debugger attach/eval is unavailable (e.g. DevTools open).
          }
        }
        if (attempt >= backoffs.length || Date.now() >= deadline - 100) {
          throw new Error(formatUnreachableError(fresh, err, isFreshComplete));
        }
        const waited = await wakeOrWaitTab(fresh, deadline - Date.now());
        if (!waited) {
          const waitMs = Math.min(backoffs[attempt], Math.max(20, deadline - Date.now() - 60));
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
    }
  }

  async function captureStateDigest(tab) {
    // Advisory, zero-side-effect probe: never trigger tab reload, permission latching,
    // retry backoffs, or CDP isolated-world creation just to compute a state delta.
    try {
      const res = await sendPageOnce(tab.id, { type: 'AGENTLIMB_STATE_DIGEST' }, 400);
      if (res && res.ok && typeof res.nodeCount === 'number') return res;
      return null;
    } catch (_) {
      return null;
    }
  }

  async function finalizeActionDelta(tab, beforeDigest, beforeTab) {
    if (!beforeDigest) return null;
    if (stateSettleMs > 0) {
      await new Promise((r) => setTimeout(r, stateSettleMs));
    }
    const afterTab = await chrome.tabs.get(tab.id).catch(() => null);
    const afterDigest = afterTab ? await captureStateDigest(afterTab) : null;
    return computeStateDelta(beforeDigest, afterDigest, beforeTab, afterTab);
  }

  async function prepareForInput(tab, { showCursor = true } = {}) {
    const isActive = tab.active;
    if (!isActive) {
      await dbg.setFocusEmulation(tab.id, true);
      await dbg.muteForControl(tab.id);
    }
    if (showCursor) {
      driving.add(tab.id);
      chrome.tabs.sendMessage(tab.id, { type: 'AGENTLIMB_SHOW_INDICATOR', tabId: tab.id }, { frameId: 0 }).catch(() => {});
    }
    return isActive;
  }

  async function endInput(tab) {
    // Focus emulation stays enabled only while we keep acting; Chrome clears it
    // on detach. Leaving it on is harmless and avoids flapping.
  }

  function moveCursor(tab, x, y) {
    chrome.tabs.sendMessage(tab.id, { type: 'AGENTLIMB_MOVE_CURSOR', x, y }, { frameId: 0 }).catch(() => {});
  }

  async function resolvePoint(tab, args) {
    if (typeof args.x === 'number' && typeof args.y === 'number') {
      return { x: args.x, y: args.y };
    }
    let selector = args.selector;
    if (args.ref != null) {
      const res = await pageMessage(tab, { type: 'AGENTLIMB_RESOLVE_REF', ref: args.ref });
      if (!res.ok) throw new Error(res.error || `cannot resolve ref ${args.ref}`);
      return { x: res.x, y: res.y };
    }
    if (selector) {
      // Resolve inside the page: it scrolls the element into view first, so the
      // coordinates are always inside the viewport.
      const res = await pageMessage(tab, { type: 'AGENTLIMB_RESOLVE_SELECTOR', selector });
      if (!res.ok) throw new Error(res.error || `selector not found: ${selector}`);
      return { x: res.x, y: res.y };
    }
    throw new Error('provide ref, selector, or x/y coordinates');
  }

  async function dispatchMouse(tab, type, x, y, extra = {}) {
    await dbg.send(tab.id, 'Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      clickCount: 1,
      ...extra,
    });
  }

  async function pressKey(tab, keyName, modifiers = '') {
    const spec = KEY_MAP[String(keyName).toLowerCase()] || { key: keyName, code: `Key${keyName}`, vk: keyName.toUpperCase().charCodeAt(0) };
    const mods = String(modifiers).toLowerCase();
    const modifierFlags = {
      alt: mods.includes('alt') ? 1 : 0,
      ctrl: mods.includes('ctrl') ? 1 : 0,
      meta: mods.includes('meta') || mods.includes('cmd') ? 1 : 0,
      shift: mods.includes('shift') ? 1 : 0,
    };
    const modifiersBitmask = modifierFlags.alt * 1 + modifierFlags.ctrl * 2 + modifierFlags.meta * 4 + modifierFlags.shift * 8;
    const base = {
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.vk,
      nativeVirtualKeyCode: spec.vk,
      modifiers: modifiersBitmask,
    };
    await dbg.send(tab.id, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await dbg.send(tab.id, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  function describeTab(tab) {
    return {
      id: tab.id,
      windowId: tab.windowId,
      title: tab.title || '',
      url: tab.url || '',
      active: !!tab.active,
      status: tab.status || '',
      muted: tab.mutedInfo?.muted === true,
      groupId: tab.groupId ?? -1,
    };
  }

  async function waitForTabLoad(tabId, timeoutMs = 15000, { expectNewLoad = false, previousUrl = '' } = {}) {
    const started = Date.now();
    return new Promise((resolve) => {
      let settled = false;
      let sawLoading = false;
      let graceTimer;
      const clean = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(graceTimer);
        chrome.tabs.onUpdated?.removeListener?.(listener);
        resolve(res);
      };
      const timer = setTimeout(() => {
        clean({ ok: false, error: 'load wait timed out' });
      }, timeoutMs);
      function listener(updatedTabId, info) {
        if (updatedTabId !== tabId) return;
        if (info.status === 'loading' || (previousUrl && info.url && info.url !== previousUrl)) {
          sawLoading = true;
        }
        if (info.status === 'complete' && (!expectNewLoad || sawLoading)) {
          clean({ ok: true, waitedMs: Date.now() - started });
        }
      }
      chrome.tabs.onUpdated?.addListener?.(listener);
      // Already complete?
      chrome.tabs.get(tabId).then((t) => {
        if (!t || settled) return;
        if (!expectNewLoad) {
          if (t.status === 'complete') clean({ ok: true, waitedMs: Date.now() - started });
          return;
        }
        if (t.status === 'loading' || t.pendingUrl) {
          sawLoading = true;
          return;
        }
        if (t.status === 'complete' && previousUrl && t.url && t.url !== previousUrl) {
          clean({ ok: true, waitedMs: Date.now() - started });
          return;
        }
        if (t.status === 'complete') {
          graceTimer = setTimeout(() => {
            if (settled || sawLoading) return;
            chrome.tabs.get(tabId).then((latest) => {
              if (!settled && !sawLoading && latest?.status === 'complete' && !latest?.pendingUrl) {
                clean({ ok: true, waitedMs: Date.now() - started });
              }
            }).catch(() => {});
          }, Math.min(250, timeoutMs));
        }
      }).catch(() => {});
    });
  }

  // ── tool implementations ───────────────────────────────────────────────────
  const tools = {
    async tabs_context({ tabId } = {}, channelKey = null) {
      if (tabId != null) {
        const tab = await resolveTab(tabId, channelKey);
        return { ok: true, tab: describeTab(tab) };
      }
      const tabs = await chrome.tabs.query({});
      let siteAccessWarning = null;
      if (typeof chrome?.permissions?.getAll === 'function') {
        const perms = await chrome.permissions.getAll().catch(() => null);
        if (perms && Array.isArray(perms.origins) && !perms.origins.includes('<all_urls>') && !perms.origins.includes('*://*/*')) {
          siteAccessWarning = 'Site access is restricted (not "On all sites"); content scripts cannot auto-inject until changed in chrome://extensions -> AgentLimb -> Details -> Site access.';
        }
      }
      if (!siteAccessWarning && suspectedSiteAccessRestricted) {
        siteAccessWarning = 'Content script injection failed on a fresh http(s) tab — Chrome Site access for AgentLimb is likely set to "On click". Open chrome://extensions -> AgentLimb -> Details -> Site access and set it to "On all sites".';
      }
      return {
        ok: true,
        count: tabs.length,
        tabs: tabs.map(describeTab),
        ...(siteAccessWarning ? { siteAccessRestricted: true, siteAccessHint: siteAccessWarning } : {}),
      };
    },

    async tab_new({ url, active = false } = {}, channelKey = null) {
      let targetUrl = url || 'about:blank';
      if (targetUrl !== 'about:blank' && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)) {
        targetUrl = `https://${targetUrl}`;
      }
      const created = await chrome.tabs.create({ url: targetUrl, active: active === true });
      // Mark only AI-created tabs. Never regroup the user's existing tabs.
      // While the agent works the group is titled "⏳ AgentLimb" (see service-worker
      // setBusy), so match both spellings or every busy moment would spawn a second group.
      const groups = await chrome.tabGroups.query({ windowId: created.windowId });
      const existing = groups.find((group) => group.color === 'orange' && /^(⏳ )?AgentLimb$/.test(group.title || ''));
      const groupId = await chrome.tabs.group({
        tabIds: [created.id],
        ...(existing ? { groupId: existing.id } : { createProperties: { windowId: created.windowId } }),
      });
      if (!existing) await chrome.tabGroups.update(groupId, { title: 'AgentLimb', color: 'orange', collapsed: false });
      // Don't hand back a tab whose url is still '' — the very next tool call
      // (read_page / wait / computer) would be rejected by assertInjectable.
      const tab = (await waitForTabUrl(created.id, { timeoutMs: url ? 10000 : 1500 })) || created;
      if (/^https?:/i.test(tab.url || targetUrl)) freshSessionTabs.add(tab.id);
      agentTabId = tab.id;
      if (channelKey != null) channelAgentTabs.set(channelKey, tab.id);
      return { ok: true, tab: describeTab(tab), group: { id: groupId, title: 'AgentLimb', color: 'orange' } };
    },

    async tab_close({ tabId }) {
      await chrome.tabs.remove(tabId);
      driving.delete(tabId);
      freshSessionTabs.delete(tabId);
      isolatedWorlds.delete(tabId);
      if (agentTabId === tabId) agentTabId = null;
      for (const [k, v] of channelAgentTabs) {
        if (v === tabId) channelAgentTabs.delete(k);
      }
      return { ok: true, closed: tabId };
    },

    async tab_activate({ tabId }, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(tabId, { active: true });
      return { ok: true, tab: describeTab(await chrome.tabs.get(tabId)) };
    },

    async read_page({ tabId, filter, depth, limit } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      assertInjectable(tab);
      const res = await pageMessage(tab, {
        type: 'AGENTLIMB_READ_PAGE',
        options: { filter, depth, limit },
      });
      if (!res.ok) throw new Error(res.error || 'read_page failed');
      return {
        ok: true,
        url: tab.url,
        title: tab.title,
        tree: res.tree,
        elementCount: res.count,
        truncated: !!res.truncated,
      };
    },

    async find({ tabId, query, selector, limit } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      assertInjectable(tab);
      const res = await pageMessage(tab, {
        type: 'AGENTLIMB_FIND',
        options: { query, selector, limit },
      });
      if (!res.ok) throw new Error(res.error || 'find failed');
      return { ok: true, count: res.count, matches: res.matches };
    },

    async computer(args = {}, channelKey = null) {
      const tab = await resolveTab(args.tabId, channelKey);
      assertInjectable(tab);
      const action = args.action;

      if (action === 'screenshot') {
        await dbg.attach(tab.id);
        const wasDriving = driving.has(tab.id);
        if (wasDriving) {
          await chrome.tabs.sendMessage(tab.id, { type: 'AGENTLIMB_HIDE_INDICATOR' }, { frameId: 0 }).catch(() => {});
        }
        try {
          const shot = await dbg.screenshot(tab.id, {
            format: args.format || 'jpeg',
            fullPage: args.fullPage === true,
          });
          return {
            ok: true,
            image: {
              data: shot.data,
              mimeType: `image/${shot.format}`,
              quality: shot.quality,
            },
          };
        } finally {
          if (wasDriving) {
            chrome.tabs.sendMessage(tab.id, { type: 'AGENTLIMB_SHOW_INDICATOR', tabId: tab.id }, { frameId: 0 }).catch(() => {});
          }
        }
      }

      await prepareForInput(tab);
      const trackDelta = action !== 'hover';
      const beforeTab = trackDelta ? { url: tab.url || '', title: tab.title || '', status: tab.status || '' } : null;
      const beforeDigest = trackDelta ? await captureStateDigest(tab) : null;

      if (action === 'type') {
        const text = args.text != null ? args.text : args.value;
        if (text == null) throw new Error('type action requires text');
        // Focus the target first when a ref/selector is given.
        if (args.ref != null || args.selector) {
          const point = await resolvePoint(tab, args);
          await dispatchMouse(tab, 'mousePressed', point.x, point.y, { buttons: 1 });
          await dispatchMouse(tab, 'mouseReleased', point.x, point.y, { buttons: 0 });
        }
        const raw = String(text);
        const parts = raw.split('\n');
        for (let i = 0; i < parts.length; i++) {
          if (parts[i]) await dbg.send(tab.id, 'Input.insertText', { text: parts[i] });
          if (i < parts.length - 1) await pressKey(tab, 'Enter');
        }
        const delta = await finalizeActionDelta(tab, beforeDigest, beforeTab);
        return { ok: true, typed: raw.length, ...(delta ? { delta } : {}) };
      }

      if (action === 'key') {
        if (!args.key) throw new Error('key action requires key');
        await pressKey(tab, args.key, args.modifiers);
        const delta = await finalizeActionDelta(tab, beforeDigest, beforeTab);
        return { ok: true, key: args.key, ...(delta ? { delta } : {}) };
      }

      if (action === 'scroll') {
        const deltaY = typeof args.deltaY === 'number' ? args.deltaY
          : typeof args.amount === 'number'
            ? (args.direction === 'up' ? -Math.abs(args.amount) : Math.abs(args.amount)) * 100
            : 600;
        await dispatchMouse(tab, 'mouseWheel', args.x ?? 100, args.y ?? 100, { deltaX: 0, deltaY });
        const delta = await finalizeActionDelta(tab, beforeDigest, beforeTab);
        return { ok: true, scrolled: deltaY, ...(delta ? { delta } : {}) };
      }

      if (action === 'drag') {
        const from = await resolvePoint(tab, { ref: args.ref, selector: args.selector, x: args.x, y: args.y });
        const to = await resolvePoint(tab, { ref: args.ref2, selector: args.selector2, x: args.x2, y: args.y2 });
        await dispatchMouse(tab, 'mouseMoved', from.x, from.y);
        await dispatchMouse(tab, 'mousePressed', from.x, from.y);
        const steps = 8;
        for (let i = 1; i <= steps; i++) {
          await dispatchMouse(tab, 'mouseMoved',
            Math.round(from.x + ((to.x - from.x) * i) / steps),
            Math.round(from.y + ((to.y - from.y) * i) / steps),
            { buttons: 1 });
        }
        await dispatchMouse(tab, 'mouseReleased', to.x, to.y);
        const delta = await finalizeActionDelta(tab, beforeDigest, beforeTab);
        return { ok: true, from, to, ...(delta ? { delta } : {}) };
      }

      // click family + hover
      const point = await resolvePoint(tab, args);
      moveCursor(tab, point.x, point.y);
      if (action === 'hover') {
        await dispatchMouse(tab, 'mouseMoved', point.x, point.y);
        return { ok: true, ...point };
      }
      const clickCount = action === 'triple_click' ? 3 : action === 'double_click' ? 2 : 1;
      const button = action === 'right_click' ? 'right' : 'left';
      const buttons = button === 'right' ? 2 : 1;
      await dispatchMouse(tab, 'mouseMoved', point.x, point.y);
      await dispatchMouse(tab, 'mousePressed', point.x, point.y, { button, buttons, clickCount });
      await dispatchMouse(tab, 'mouseReleased', point.x, point.y, { button, buttons: 0, clickCount });
      const delta = await finalizeActionDelta(tab, beforeDigest, beforeTab);
      return { ok: true, ...point, action, ...(delta ? { delta } : {}) };
    },

    async form_input({ tabId, ref, selector, value } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      assertInjectable(tab);
      const beforeTab = { url: tab.url || '', title: tab.title || '', status: tab.status || '' };
      const beforeDigest = await captureStateDigest(tab);
      const res = await pageMessage(tab, {
        type: 'AGENTLIMB_FORM_INPUT',
        options: { ref, selector, value },
      });
      if (!res.ok) throw new Error(res.error || 'form_input failed');
      const delta = await finalizeActionDelta(tab, beforeDigest, beforeTab);
      return delta ? { ...res, delta } : res;
    },

    async upload_file({ tabId, ref, selector, files, timeout = 1500 } = {}, channelKey = null) {
      if (!Array.isArray(files) || files.length === 0 || !files.every((f) => typeof f === 'string' && f.trim())) {
        throw new Error('upload_file requires a non-empty files array of absolute paths');
      }
      const tab = await resolveTab(tabId, channelKey);
      assertInjectable(tab);
      await prepareForInput(tab, { showCursor: false });

      let tagToken = null;
      let querySelector = selector || 'input[type="file"]';
      let objectId = null;
      const waitBudgetMs = Math.max(0, Math.min(Number.isFinite(Number(timeout)) ? Number(timeout) : 1500, 10000));

      try {
        if (ref != null) {
          tagToken = `u-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          const tagged = await pageMessage(tab, {
            type: 'AGENTLIMB_TAG_FILE_INPUT',
            options: { ref, token: tagToken },
          });
          if (!tagged.ok) throw new Error(tagged.error || `cannot resolve file input for ref ${ref}`);
          querySelector = `[data-agentlimb-upload-target="${tagToken}"]`;
        }

        const findExpr = `(() => {
          const sel = ${JSON.stringify(querySelector)};
          const toFileInput = (el) => {
            if (!el || el.nodeType !== 1) return null;
            if (el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'file') return el;
            if (el.tagName === 'LABEL' && el.control && el.control.tagName === 'INPUT' && String(el.control.type || '').toLowerCase() === 'file') {
              return el.control;
            }
            const inner = el.querySelector && el.querySelector('input[type="file"]:not([disabled])')
              || (el.querySelector && el.querySelector('input[type="file"]'));
            return inner || null;
          };
          const walk = (root) => {
            if (!root || !root.querySelectorAll) return null;
            let disabledFallback = null;
            for (const direct of root.querySelectorAll(sel)) {
              const matched = toFileInput(direct);
              if (matched) {
                if (!matched.disabled) return matched;
                if (!disabledFallback) disabledFallback = matched;
              }
            }
            for (const el of root.querySelectorAll('*')) {
              if (el.shadowRoot) {
                const hit = walk(el.shadowRoot);
                if (hit) {
                  if (!hit.disabled) return hit;
                  if (!disabledFallback) disabledFallback = hit;
                }
              }
              if (el.tagName === 'IFRAME') {
                try {
                  if (el.contentDocument) {
                    const hit = walk(el.contentDocument);
                    if (hit) {
                      if (!hit.disabled) return hit;
                      if (!disabledFallback) disabledFallback = hit;
                    }
                  }
                } catch (_) {}
              }
            }
            return disabledFallback;
          };
          return walk(document);
        })()`;

        const findDeadline = Date.now() + (ref != null ? 0 : waitBudgetMs);
        const retryDelays = [150, 250, 400, 600];
        let attempt = 0;
        while (true) {
          const evalRes = await dbg.send(tab.id, 'Runtime.evaluate', {
            expression: findExpr,
            returnByValue: false,
            awaitPromise: false,
          });
          if (evalRes?.exceptionDetails) {
            throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'failed to locate file input');
          }
          objectId = evalRes?.result?.objectId || null;
          if (objectId) break;
          const remaining = findDeadline - Date.now();
          if (remaining <= 0) break;
          const delay = Math.min(retryDelays[Math.min(attempt, retryDelays.length - 1)], remaining);
          attempt += 1;
          await new Promise((r) => setTimeout(r, delay));
        }
        if (!objectId) {
          throw new Error(ref != null
            ? `file input for ref ${ref} not found`
            : `file input not found for selector: ${querySelector} (waited ${waitBudgetMs}ms; ensure the upload UI is open and mounted)`);
        }

        const metaRes = await dbg.send(tab.id, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function() { return { tag: this.tagName, type: String(this.type || "").toLowerCase(), multiple: Boolean(this.multiple), accept: this.getAttribute("accept") || "" }; }',
          returnByValue: true,
        });
        const meta = metaRes?.result?.value || {};
        if (meta.tag !== 'INPUT' || meta.type !== 'file') {
          throw new Error(`target element is not an <input type="file"> (got <${String(meta.tag || 'unknown').toLowerCase()}>)`);
        }
        if (files.length > 1 && !meta.multiple) {
          throw new Error(`target <input type="file"> does not accept multiple files (tried to upload ${files.length})`);
        }

        await dbg.send(tab.id, 'DOM.enable');
        const described = await dbg.send(tab.id, 'DOM.describeNode', { objectId });
        const backendNodeId = described?.node?.backendNodeId;
        const setParams = backendNodeId != null ? { files, backendNodeId } : { files, objectId };
        await dbg.send(tab.id, 'DOM.setFileInputFiles', setParams);

        const verifyRes = await dbg.send(tab.id, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function() { return Array.from(this.files || []).map((f) => ({ name: f.name, size: f.size, type: f.type })); }',
          returnByValue: true,
        });
        const attachedFiles = Array.isArray(verifyRes?.result?.value) ? verifyRes.result.value : [];

        return {
          ok: true,
          count: attachedFiles.length || files.length,
          files: attachedFiles.length ? attachedFiles : files.map((p) => ({ name: p.split(/[\\/]/).pop() || p })),
          target: ref != null ? `ref=${String(ref).replace(/^\s*(?:ref\s*[:=]\s*|#)/i, '').trim()}` : querySelector,
        };
      } finally {
        if (objectId) {
          await dbg.send(tab.id, 'Runtime.releaseObject', { objectId }).catch(() => {});
        }
        if (tagToken) {
          await pageMessage(tab, {
            type: 'AGENTLIMB_UNTAG_FILE_INPUT',
            options: { token: tagToken },
          }).catch(() => {});
        }
      }
    },

    async navigate({ url, tabId, waitForLoad = true, timeout = 15000 } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      const previousUrl = tab.url || '';
      const stripHash = (u) => String(u || '').split('#')[0];
      if (url === 'back') {
        await chrome.tabs.goBack(tab.id);
        freshSessionTabs.add(tab.id);
        isolatedWorlds.delete(tab.id);
        if (waitForLoad) await waitForTabLoad(tab.id, timeout, { expectNewLoad: true, previousUrl });
        return { ok: true, url: (await chrome.tabs.get(tab.id)).url };
      }
      if (url === 'forward') {
        await chrome.tabs.goForward(tab.id);
        freshSessionTabs.add(tab.id);
        isolatedWorlds.delete(tab.id);
        if (waitForLoad) await waitForTabLoad(tab.id, timeout, { expectNewLoad: true, previousUrl });
        return { ok: true, url: (await chrome.tabs.get(tab.id)).url };
      }
      let targetUrl = String(url || '').trim();
      if (targetUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)) {
        targetUrl = `https://${targetUrl}`;
      }
      if (!/^https?:\/\//i.test(targetUrl)) throw new Error(`navigate requires an absolute http(s) URL: ${url}`);
      await chrome.tabs.update(tab.id, { url: targetUrl });
      freshSessionTabs.add(tab.id);
      isolatedWorlds.delete(tab.id);
      if (waitForLoad) {
        const expectNewLoad = stripHash(targetUrl) !== stripHash(previousUrl);
        const load = await waitForTabLoad(tab.id, timeout, { expectNewLoad, previousUrl });
        if (!load.ok) return { ok: true, url: targetUrl, warning: load.error };
      }
      return { ok: true, url: targetUrl };
    },

    async javascript_eval({ expression, tabId, timeout = 15000 } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      assertInjectable(tab);
      const evalTimeout = Math.max(1000, Math.min(Number.isFinite(Number(timeout)) ? Number(timeout) : 15000, 25000));
      let result;
      try {
        result = await dbg.send(tab.id, 'Runtime.evaluate', {
          expression: String(expression),
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
          timeout: evalTimeout,
        }, evalTimeout + 3000);
      } catch (error) {
        if (/timed out/i.test(error?.message || '')) {
          throw new Error(`javascript_eval timed out after ${evalTimeout}ms — avoid long polling, sleep loops, or hanging Promises inside javascript_eval; use the wait tool or short non-blocking checks instead.`);
        }
        throw error;
      }
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'eval threw');
      }
      return { ok: true, result: result.result?.value };
    },

    async wait({ tabId, selector, text, condition, timeout } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      assertInjectable(tab);
      const res = await pageMessage(tab, {
        type: 'AGENTLIMB_WAIT',
        options: { selector, text, condition, timeout },
      }, Math.min((timeout || 10000) + 5000, 40000));
      return res;
    },

    async read_console_messages({ tabId, limit, level } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      const items = dbg.readConsole(tab.id, { limit, level });
      return { ok: true, count: items.length, messages: items };
    },

    async read_network_requests({ tabId, limit, urlFilter } = {}, channelKey = null) {
      const tab = await resolveTab(tabId, channelKey);
      const items = dbg.readNetwork(tab.id, { limit, urlFilter });
      return { ok: true, count: items.length, requests: items };
    },

    async browser_batch({ actions } = {}, channelKey = null) {
      if (!Array.isArray(actions) || !actions.length) throw new Error('browser_batch requires actions[]');
      if (actions.length > 20) throw new Error('browser_batch supports at most 20 actions');
      const results = [];
      for (const entry of actions) {
        const name = entry && entry.tool;
        const fn = tools[name];
        if (!fn) {
          results.push({ tool: name, ok: false, error: `unknown tool: ${name}` });
          continue;
        }
        try {
          const result = await fn(entry.args || {}, channelKey);
          results.push({ tool: name, ...result });
        } catch (error) {
          const fault = classifyAgentLimbFault(error.message, name);
          results.push({ tool: name, ok: false, error: error.message, faultLayer: fault.layer });
          // Stop the batch on failure — subsequent steps likely depend on it.
          break;
        }
      }
      return { ok: results.every((r) => r.ok !== false), results };
    },

    async ping() {
      return { ok: true, pong: true, at: new Date().toISOString(), debugger: dbg.status() };
    },
  };

  async function execute(toolName, args = {}, { channelKey = null } = {}) {
    const fn = tools[toolName];
    if (!fn) throw new Error(`unknown tool: ${toolName}`);
    return fn(args, channelKey);
  }

  return {
    execute,
    driving,
    stopDriving(tabId) {
      driving.delete(tabId);
      if (tabId != null) {
        chrome.tabs.sendMessage(tabId, { type: 'AGENTLIMB_HIDE_INDICATOR' }, { frameId: 0 }).catch(() => {});
        dbg.restoreMute(tabId);
      }
    },
    stopAllDriving() {
      for (const tabId of [...driving]) {
        chrome.tabs.sendMessage(tabId, { type: 'AGENTLIMB_HIDE_INDICATOR' }, { frameId: 0 }).catch(() => {});
        dbg.restoreMute(tabId);
      }
      driving.clear();
      agentTabId = null;
      channelAgentTabs.clear();
      if (marker) void marker.clear();
    },
    resetAgentTab(channelKey = null) {
      if (channelKey != null) {
        channelAgentTabs.delete(channelKey);
        return;
      }
      agentTabId = null;
      channelAgentTabs.clear();
    },
    get agentTabId() { return agentTabId; },
  };
}
