import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createRouter } from '../kernel/control/background/router.js';
import { createDebuggerManager } from '../kernel/control/background/debugger.js';
import { computeStateDelta } from '../kernel/shared/state-delta.js';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const a11ySrc = readFileSync(join(root, 'kernel/control/content/a11y-tree.js'), 'utf8');

function createDomSandbox({ hidden = true, closedShadows = new Map() } = {}) {
  class MockEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
      this.cancelable = !!init.cancelable;
      this.defaultPrevented = false;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
  }
  class MockInputEvent extends MockEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.inputType = init.inputType || '';
      this.data = init.data ?? null;
    }
  }

  function makeEl({ tagName, id = '', attrs = {}, text = '', rect = { x: 20, y: 30, width: 100, height: 32 }, doc }) {
    const listeners = new Map();
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      id,
      type: attrs.type || '',
      value: attrs.value || '',
      checked: !!attrs.checked,
      disabled: !!attrs.disabled,
      hidden: !!attrs.hidden,
      isConnected: true,
      isContentEditable: attrs.contenteditable === 'true',
      offsetParent: {},
      scrollTop: 0,
      scrollLeft: 0,
      scrollHeight: attrs.scrollHeight || rect.height,
      clientHeight: attrs.clientHeight || rect.height,
      scrollWidth: rect.width,
      clientWidth: rect.width,
      children: [],
      childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
      _text: text,
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this._text + this.children.map((c) => c.textContent).join(' ');
      },
      set textContent(v) {
        this._text = String(v);
        this.childNodes = this._text ? [{ nodeType: 3, textContent: this._text }] : [];
      },
      get innerText() { return this.textContent; },
      shadowRoot: null,
      ownerDocument: doc,
      getAttribute(name) {
        if (name === 'id') return this.id || null;
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      setAttribute(name, val) { attrs[name] = String(val); },
      removeAttribute(name) { delete attrs[name]; },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      getRootNode() { return doc; },
      closest() { return null; },
      getBoundingClientRect() {
        return {
          x: rect.x, y: rect.y, left: rect.x, top: rect.y,
          width: rect.width, height: rect.height,
          right: rect.x + rect.width, bottom: rect.y + rect.height,
        };
      },
      scrollIntoView() {},
      scrollBy({ left = 0, top = 0 }) {
        this.scrollLeft += left;
        this.scrollTop += top;
      },
      focus() { doc.activeElement = el; },
      addEventListener(type, fn) {
        const arr = listeners.get(type) || [];
        arr.push(fn);
        listeners.set(type, arr);
      },
      dispatchEvent(ev) {
        const arr = listeners.get(ev.type) || [];
        for (const fn of arr) fn(ev);
        return !ev.defaultPrevented;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const all = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            all.push(c);
            walk(c);
          }
        };
        walk(this);
        return filterSelector(all, sel);
      },
    };
    return el;
  }

  function filterSelector(nodes, sel) {
    if (sel === '*') return nodes;
    const parts = sel.split(',').map((s) => s.trim());
    return nodes.filter((n) => parts.some((p) => {
      if (p === '*') return true;
      if (p.startsWith('#')) return n.id === p.slice(1);
      if (p === '[role="dialog"]') return (n.getAttribute('role') || '').toLowerCase() === 'dialog';
      if (p === '[role="alertdialog"]') return (n.getAttribute('role') || '').toLowerCase() === 'alertdialog';
      if (p === 'dialog[open]') return n.tagName === 'DIALOG' && n.hasAttribute('open');
      if (p === '[role="listbox"]') return (n.getAttribute('role') || '').toLowerCase() === 'listbox';
      if (p === '[role="menu"]') return (n.getAttribute('role') || '').toLowerCase() === 'menu';
      if (p === 'button') return n.tagName === 'BUTTON';
      return false;
    }));
  }

  const doc = {
    hidden,
    title: 'FastPath SPA',
    baseURI: 'https://example.com/studio',
    readyState: 'complete',
    activeElement: null,
    defaultView: {
      getComputedStyle: (el) => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        position: 'static',
        overflowY: el.scrollHeight > el.clientHeight ? 'auto' : 'visible',
      }),
    },
    getElementById(id) { return this.querySelector(`#${id}`); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    getElementsByTagName() { return this.body.querySelectorAll('*'); },
  };
  doc.documentElement = makeEl({ tagName: 'html', doc });
  doc.body = makeEl({ tagName: 'body', doc });
  doc.documentElement.children = [doc.body];

  const windowObj = {
    document: doc,
    location: { href: 'https://example.com/studio' },
    navigator: {},
    scrollX: 0,
    scrollY: 0,
    Event: MockEvent,
    InputEvent: MockInputEvent,
    // Simulate a completely paused background tab rAF (never invokes callback!)
    requestAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    MutationObserver: class { observe() {} disconnect() {} },
  };

  const sandbox = {
    window: windowObj,
    document: doc,
    location: windowObj.location,
    navigator: windowObj.navigator,
    Event: MockEvent,
    InputEvent: MockInputEvent,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    MutationObserver: windowObj.MutationObserver,
    chrome: {
      dom: {
        openOrClosedShadowRoot: (el) => closedShadows.get(el) || el.shadowRoot || null,
      },
      runtime: { onMessage: { addListener() {}, removeListener() {} } },
    },
  };
  vm.runInNewContext(a11ySrc, sandbox);
  return { doc, makeEl, filterSelector, closedShadows, dispatch: sandbox.window.__agentlimbDispatch };
}

// ── 1. Background tab rAF hang immunity + Closed Shadow DOM + Rich Text ──────
test('a11y-tree skips paused background rAF, pierces closed Shadow DOM, and drives beforeinput rich-text editors', async () => {
  const closedShadows = new Map();
  const { doc, makeEl, filterSelector, dispatch } = createDomSandbox({ hidden: true, closedShadows });

  // Closed Shadow DOM host (<xhs-publish-btn>)
  const shadowHost = makeEl({ tagName: 'xhs-publish-btn', rect: { x: 0, y: 0, width: 0, height: 0 }, doc });
  const closedBtn = makeEl({ tagName: 'button', id: 'closed-pub', text: '立即发布', rect: { x: 400, y: 600, width: 120, height: 40 }, doc });
  const shadowRoot = {
    children: [closedBtn],
    querySelector(s) { return this.querySelectorAll(s)[0] || null; },
    querySelectorAll(s) { return filterSelector([closedBtn], s); },
  };
  closedShadows.set(shadowHost, shadowRoot);

  // Rich-text contenteditable editor with Lexical-style beforeinput state machine
  const rich = makeEl({ tagName: 'div', id: 'lexical-editor', attrs: { contenteditable: 'true', role: 'textbox', 'aria-label': '作品简介' }, doc });
  let frameworkState = '';
  rich.addEventListener('beforeinput', (ev) => {
    if (ev.inputType === 'insertText') frameworkState = String(ev.data || '');
  });

  doc.body.children.push(rich, shadowHost);

  // 1) Closed Shadow DOM visible in find & resolveTarget with 0ms rAF stall even though rAF never fires!
  const t0 = Date.now();
  const found = await dispatch({ type: 'AGENTLIMB_FIND', options: { query: '立即发布' } });
  assert.equal(found.ok, true);
  assert.equal(found.count, 1);
  assert.equal(found.matches[0].name, '立即发布');

  const pt = await dispatch({ type: 'AGENTLIMB_RESOLVE_TARGET', options: { text: '立即发布', role: 'button' } });
  const elapsed = Date.now() - t0;
  assert.equal(pt.ok, true);
  assert.equal(pt.x, 460);
  assert.equal(pt.y, 620);
  assert.ok(elapsed < 100, `background layout settle must not stall on rAF (took ${elapsed}ms)`);

  // 2) Rich-text contenteditable triggers beforeinput AND updates DOM text
  const inputRes = await dispatch({
    type: 'AGENTLIMB_FORM_INPUT',
    options: { selector: '#lexical-editor', value: '零回合极速富文本写入' },
  });
  assert.equal(inputRes.ok, true);
  assert.equal(frameworkState, '零回合极速富文本写入');
  assert.equal(rich.textContent, '零回合极速富文本写入');
});

// ── 2. Modal-first priority + mode:"diff" + zero-turn dialogInteractive ──────
test('a11y-tree prioritizes active modal above 120 nav buttons, computes compact diff, and hydrates dialogInteractive', async () => {
  const { doc, makeEl, dispatch } = createDomSandbox({ hidden: true });

  for (let i = 0; i < 120; i++) {
    doc.body.children.push(makeEl({ tagName: 'button', text: `顶部导航 #${i + 1}`, doc }));
  }

  const initialRead = await dispatch({ type: 'AGENTLIMB_READ_PAGE', options: { limit: 50 } });
  assert.equal(initialRead.ok, true);
  assert.equal(initialRead.truncated, true);
  const digestBefore = await dispatch({ type: 'AGENTLIMB_STATE_DIGEST' });

  // Append a modal at the very bottom of body (after 120 nav buttons)
  const modal = makeEl({ tagName: 'div', id: 'sched-modal', attrs: { role: 'dialog', 'aria-label': '定时发布' }, doc });
  const confirmBtn = makeEl({ tagName: 'button', id: 'ok-btn', text: '确认排期', doc });
  modal.children.push(confirmBtn);
  doc.body.children.push(modal);

  // Zero-turn hydration via stateDigest + computeStateDelta
  const digestAfter = await dispatch({ type: 'AGENTLIMB_STATE_DIGEST' });
  const delta = computeStateDelta(digestBefore, digestAfter);
  assert.equal(delta.changed, true);
  assert.ok(Array.isArray(delta.dialogInteractive) && delta.dialogInteractive.length >= 1);
  assert.ok(delta.dialogInteractive.some((c) => c.name === '确认排期'));

  // Default read_page with limit=20 STILL surfaces the active modal at the very top!
  const modalRead = await dispatch({ type: 'AGENTLIMB_READ_PAGE', options: { limit: 20 } });
  assert.match(modalRead.tree, /\[active-dialog\] "定时发布"/);
  assert.match(modalRead.tree, /确认排期/);

  // Diff read right after with no further changes emits 0 unchanged clutter lines
  const diffNoChange = await dispatch({ type: 'AGENTLIMB_READ_PAGE', options: { limit: 20, mode: 'diff' } });
  assert.equal(diffNoChange.mode, 'diff');
  assert.equal(diffNoChange.changedCount, 0);
  assert.ok(diffNoChange.unchangedCount > 0);

  // Inner scroll container updates innerScroll digest and prevents false UNCHANGED_STATE
  const listBox = makeEl({
    tagName: 'div',
    id: 'inner-list',
    attrs: { role: 'listbox', scrollHeight: 600, clientHeight: 120 },
    doc,
  });
  doc.body.children.push(listBox);
  const preScroll = await dispatch({ type: 'AGENTLIMB_STATE_DIGEST' });
  const scrollRes = await dispatch({ type: 'AGENTLIMB_SCROLL_TARGET', options: { selector: '#inner-list', deltaY: 240 } });
  assert.equal(scrollRes.ok, true);
  assert.equal(scrollRes.scrolledContainer, true);
  assert.equal(scrollRes.scrollTop, 240);
  const postScroll = await dispatch({ type: 'AGENTLIMB_STATE_DIGEST' });
  const scrollDelta = computeStateDelta(preScroll, postScroll);
  assert.equal(scrollDelta.changed, true);
  assert.match(scrollDelta.summary, /inner_scroll/);
});

// ── 3. Router fast batch pipeline & Debugger 1x screenshot / JS dialog trap ──
test('router browser_batch runs single pre/post digest across N steps and surfaces trailing batchImage', async () => {
  const prevChrome = globalThis.chrome;
  let digestCalls = 0;
  let tabsGetCalls = 0;
  let counter = 0;

  globalThis.chrome = {
    tabs: {
      async get(id) {
        tabsGetCalls += 1;
        return { id, windowId: 1, url: 'https://example.com/studio', title: 'Studio', active: false, status: 'complete' };
      },
      async query() {
        return [{ id: 9, windowId: 1, url: 'https://example.com/studio', title: 'Studio', active: false, status: 'complete' }];
      },
      async sendMessage(_tabId, msg) {
        if (msg.type === 'AGENTLIMB_STATE_DIGEST') {
          digestCalls += 1;
          return {
            ok: true, url: 'https://example.com/studio', title: 'Studio',
            scrollX: 0, scrollY: 0, innerScroll: '', active: '', inputHash: '', inputLen: 0,
            dialogs: [], alerts: [], checkedCount: 0, nodeCount: 100 + counter, textLen: 500 + counter, textHash: `h${counter}`,
          };
        }
        if (msg.type === 'AGENTLIMB_RESOLVE_TARGET') return { ok: true, x: 100, y: 200, ref: 7 };
        if (msg.type === 'AGENTLIMB_FORM_INPUT') { counter += 1; return { ok: true, value: msg.options.value }; }
        return { ok: true };
      },
    },
    permissions: { async contains() { return true; } },
  };

  let focusCalls = 0;
  const dbg = {
    isAttached() { return true; },
    async attach() {},
    async send(_tabId, method) {
      if (method === 'Input.dispatchMouseEvent') counter += 1;
      return {};
    },
    async setFocusEmulation() { focusCalls += 1; },
    async muteForControl() {},
    restoreMute() {},
    async screenshot() {
      return {
        data: 'ZmFrZS1qcGVnLWJhc2U2NA==',
        format: 'jpeg',
        quality: 65,
        viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 0, scale: 1, devicePixelRatio: 2 },
      };
    },
    status() { return {}; },
  };

  try {
    const router = createRouter({ debugger: dbg, stateSettleMs: 0 });
    const batch = await router.execute('browser_batch', {
      actions: [
        { tool: 'form_input', args: { tabId: 9, text: '标题', value: 'Fast Batch' } },
        { tool: 'computer', args: { tabId: 9, action: 'click', text: '下一步', role: 'button' } },
        { tool: 'computer', args: { tabId: 9, action: 'click', text: '确认', role: 'button' } },
        { tool: 'computer', args: { tabId: 9, action: 'screenshot' } },
      ],
    });

    assert.equal(batch.ok, true);
    // 1 beforeDigest + 1 afterDigest = 2 total (NOT 3*2 = 6!)
    assert.equal(digestCalls, 2);
    // 1 initial resolveTab + 1 afterTab check = 2 total (NOT 4+!)
    assert.equal(tabsGetCalls, 2);
    assert.equal( batch.delta.changed, true );
    assert.equal(batch.batchImage.data, 'ZmFrZS1qcGVnLWJhc2U2NA==');
    // Step entry inside results must NOT duplicate raw base64 string
    assert.equal(batch.results[3].image, undefined);
    assert.equal(batch.results[3].screenshot.viewport.width, 1280);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('debugger caches focusEmulation, scales Retina DPR=2 screenshots to 1x CSS px, auto-accepts beforeunload, and reads network body', async () => {
  const prevChrome = globalThis.chrome;
  const cdpCalls = [];
  const eventListeners = [];

  globalThis.chrome = {
    runtime: { lastError: null },
    tabs: {
      async get(id) { return { id, mutedInfo: { muted: false } }; },
      async update() {},
    },
    debugger: {
      attach(_target, _ver, cb) { cb(); },
      detach(_target, cb) { cb(); },
      onDetach: { addListener() {} },
      onEvent: { addListener(fn) { eventListeners.push(fn); } },
      sendCommand(_target, method, params, cb) {
        cdpCalls.push({ method, params });
        if (method === 'Runtime.evaluate' && /devicePixelRatio/.test(params.expression)) {
          cb({ result: { value: 2 } });
          return;
        }
        if (method === 'Page.getLayoutMetrics') {
          cb({ cssVisualViewport: { clientWidth: 1280, clientHeight: 900, pageX: 0, pageY: 320 } });
          return;
        }
        if (method === 'Page.captureScreenshot') {
          cb({ data: 'c2hvdA==' });
          return;
        }
        if (method === 'Network.getResponseBody') {
          cb({ body: '{"code":0,"bvid":"BV1xx"}', base64Encoded: false });
          return;
        }
        cb({});
      },
    },
  };

  try {
    const dbg = createDebuggerManager();
    await dbg.setFocusEmulation(5, true);
    await dbg.setFocusEmulation(5, true);
    await dbg.setFocusEmulation(5, true);
    const focusCommands = cdpCalls.filter((c) => c.method === 'Emulation.setFocusEmulationEnabled');
    assert.equal(focusCommands.length, 1, 'focus emulation must be cached per attached tab');

    const shot = await dbg.screenshot(5, { format: 'jpeg' });
    const shotCmd = cdpCalls.find((c) => c.method === 'Page.captureScreenshot');
    assert.equal(shotCmd.params.clip.width, 1280);
    assert.equal(shotCmd.params.clip.height, 900);
    assert.equal(shotCmd.params.clip.scale, 0.5, 'DPR=2 must pass clip.scale=0.5 for 1:1 CSS pixels');
    assert.equal(shot.viewport.scrollY, 320);

    // beforeunload auto-accepted; confirm dialog trapped and handled on demand
    eventListeners[0]({ tabId: 5 }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave site?' });
    assert.equal(dbg.getOpenDialog(5), null);
    assert.ok(cdpCalls.some((c) => c.method === 'Page.handleJavaScriptDialog' && c.params.accept === true));

    eventListeners[0]({ tabId: 5 }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete draft?' });
    assert.equal(dbg.getOpenDialog(5)?.type, 'confirm');
    const handled = await dbg.handleDialog(5, { accept: false });
    assert.equal(handled.accepted, false);
    assert.equal(dbg.getOpenDialog(5), null);

    // Network response body lookup
    eventListeners[0]({ tabId: 5 }, 'Network.requestWillBeSent', {
      requestId: 'req-99',
      request: { url: 'https://api.example.com/submit', method: 'POST', postData: '{"title":"hi"}' },
    });
    const netBody = await dbg.readNetworkBody(5, 'req-99');
    assert.equal(netBody.body, '{"code":0,"bvid":"BV1xx"}');
    assert.equal(netBody.postData, '{"title":"hi"}');
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('router fixes live real-world pitfalls: computer.type text+value target, Enter keyDown+CR, and slow-iframe navigate early DOM-ready release', async () => {
  const prevChrome = globalThis.chrome;
  const resolveCalls = [];
  const cdpCalls = [];
  let tabUrl = 'about:blank';
  let tabStatus = 'complete';

  globalThis.chrome = {
    tabs: {
      async get(id) {
        return { id, windowId: 1, url: tabUrl, title: 'Live Test', active: false, status: tabStatus, discarded: false };
      },
      async query() {
        return [{ id: 12, windowId: 1, url: tabUrl, title: 'Live Test', active: false, status: tabStatus }];
      },
      async update(_id, patch) {
        if (patch.url) {
          tabUrl = patch.url;
          tabStatus = 'loading'; // stays 'loading' forever due to simulated 30s 3rd-party iframe!
        }
      },
      onUpdated: { addListener() {}, removeListener() {} },
      async sendMessage(_tabId, msg) {
        if (msg.type === 'AGENTLIMB_STATE_DIGEST') {
          return { ok: true, readyState: 'interactive', url: tabUrl, title: 'Live Test', nodeCount: 120, textLen: 400, textHash: 'h1' };
        }
        if (msg.type === 'AGENTLIMB_RESOLVE_TARGET') {
          resolveCalls.push(msg.options);
          const y = msg.options.text === 'Special instructions' ? 420 : 120;
          return { ok: true, x: 300, y, ref: 11 };
        }
        return { ok: true };
      },
    },
    permissions: { async contains() { return true; } },
  };

  const dbg = {
    isAttached() { return true; },
    async attach() {},
    async setFocusEmulation() {},
    async muteForControl() {},
    restoreMute() {},
    async send(_tabId, method, params) {
      cdpCalls.push({ method, params });
      return {};
    },
    status() { return {}; },
  };

  try {
    const router = createRouter({ debugger: dbg, stateSettleMs: 0 });
    const started = Date.now();
    const navRes = await router.execute('navigate', {
      tabId: 12,
      url: 'https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/dialog/',
      timeout: 8000,
    });
    const elapsed = Date.now() - started;
    assert.equal(navRes.ok, true);
    assert.equal(navRes.warning, undefined, 'slow 3rd-party iframe must not cause load wait timed out once main DOM settles');
    assert.ok(elapsed < 3500, `expected early DOM-ready release < 3.5s, got ${elapsed}ms`);

    const typeRes = await router.execute('computer', {
      tabId: 12,
      action: 'type',
      text: 'Special instructions',
      role: 'textbox',
      scope: 'dialog',
      value: 'Ring bell twice',
    });
    assert.equal(typeRes.ok, true);
    assert.equal(typeRes.typed, 'Ring bell twice'.length);
    assert.equal(resolveCalls.length, 1);
    assert.equal(resolveCalls[0].text, 'Special instructions', 'must pass target label text to resolvePoint when value is provided');
    const mousePress = cdpCalls.find((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed');
    assert.equal(mousePress.params.y, 420, 'must click Special instructions (y=420), not first textbox (y=120)');
    const insertCmd = cdpCalls.find((c) => c.method === 'Input.insertText');
    assert.equal(insertCmd.params.text, 'Ring bell twice');

    await router.execute('computer', { tabId: 12, action: 'key', key: 'Enter' });
    const enterDown = cdpCalls.find((c) => c.method === 'Input.dispatchKeyEvent' && c.params.key === 'Enter' && c.params.type !== 'keyUp');
    assert.equal(enterDown.params.type, 'keyDown');
    assert.equal(enterDown.params.text, '\r');
  } finally {
    globalThis.chrome = prevChrome;
  }
});
