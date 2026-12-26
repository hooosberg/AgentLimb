import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createBridge } from '../host/bridge-server.mjs';
import { createRouter } from '../kernel/control/background/router.js';
import { createBridgeClient } from '../kernel/control/background/bridge-client.js';
import { createDebuggerManager } from '../kernel/control/background/debugger.js';
import { BRIDGE_PORTS, STORAGE_KEYS, TEST_BRIDGE_PORTS, WIRE } from '../kernel/shared/constants.js';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// ── 1. a11y-tree.js: ref="ref=109" normalization + shadowRoot/iframe find ───
test('a11y-tree normalizes string ref="ref=N" / "N" and finds inside shadowRoot & same-origin iframe', async () => {
  const listeners = [];
  class MockEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
      this.cancelable = !!init.cancelable;
    }
  }
  function makeEl({ tagName, id = '', attrs = {}, text = '', rect = { x: 10, y: 20, width: 80, height: 24 }, ownerDocument }) {
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      id,
      type: attrs.type || '',
      value: attrs.value || '',
      checked: !!attrs.checked,
      disabled: !!attrs.disabled,
      multiple: !!attrs.multiple,
      hidden: false,
      isConnected: true,
      isContentEditable: attrs.contenteditable === 'true',
      offsetParent: {},
      children: [],
      childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
      textContent: text,
      innerText: text,
      shadowRoot: null,
      contentDocument: null,
      ownerDocument,
      getAttribute(name) {
        if (name === 'id') return id || null;
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      setAttribute(name, val) { attrs[name] = String(val); },
      removeAttribute(name) { delete attrs[name]; },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      getRootNode() { return ownerDocument; },
      closest() { return null; },
      getBoundingClientRect() {
        return {
          x: rect.x, y: rect.y, left: rect.x, top: rect.y,
          width: rect.width, height: rect.height,
          right: rect.x + rect.width, bottom: rect.y + rect.height,
        };
      },
      scrollIntoView() {},
      focus() {},
      dispatchEvent(ev) { el._events.push(ev.type); },
      _events: [],
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const all = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            all.push(c);
            walk(c);
          }
        };
        walk(this);
        if (sel === '*') return all;
        if (sel === 'body *') return all;
        if (sel.startsWith('#')) {
          const targetId = sel.slice(1);
          return all.filter((n) => n.id === targetId);
        }
        if (sel === 'button') return all.filter((n) => n.tagName === 'BUTTON');
        if (sel === 'input[type="file"]') return all.filter((n) => n.tagName === 'INPUT' && n.type === 'file');
        return [];
      },
    };
    return el;
  }

  const doc = {
    title: 'Test Page',
    baseURI: 'https://example.com/',
    readyState: 'complete',
    defaultView: {
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', position: 'static' }),
    },
    getElementById(id) {
      return this.querySelector(`#${id}`);
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      if (sel === 'body *') return this.body.querySelectorAll('*');
      return this.body.querySelectorAll(sel);
    },
  };
  doc.documentElement = makeEl({ tagName: 'html', ownerDocument: doc });
  doc.body = makeEl({ tagName: 'body', ownerDocument: doc });
  doc.documentElement.children = [doc.body];

  const mainBtn = makeEl({ tagName: 'button', id: 'main-btn', text: 'Save', rect: { x: 10, y: 20, width: 80, height: 30 }, ownerDocument: doc });
  const textInput = makeEl({ tagName: 'input', id: 'name-in', attrs: { type: 'text', placeholder: 'Name' }, rect: { x: 10, y: 60, width: 120, height: 30 }, ownerDocument: doc });
  const fileInput = makeEl({ tagName: 'input', id: 'file-in', attrs: { type: 'file' }, rect: { x: 10, y: 100, width: 120, height: 30 }, ownerDocument: doc });

  // Open shadow root host
  const shadowHost = makeEl({ tagName: 'div', id: 'shadow-host', ownerDocument: doc });
  const shadowBtn = makeEl({ tagName: 'button', id: 'shadow-btn', text: 'Shadow Submit', rect: { x: 30, y: 40, width: 90, height: 28 }, ownerDocument: doc });
  shadowHost.shadowRoot = {
    children: [shadowBtn],
    querySelectorAll(sel) {
      if (sel === '*') return [shadowBtn];
      if (sel === 'button') return [shadowBtn];
      return [];
    },
  };

  // Same-origin iframe
  const iframeDoc = {
    defaultView: doc.defaultView,
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
  };
  iframeDoc.documentElement = makeEl({ tagName: 'html', ownerDocument: iframeDoc });
  iframeDoc.body = makeEl({ tagName: 'body', ownerDocument: iframeDoc });
  iframeDoc.documentElement.children = [iframeDoc.body];
  const iframeBtn = makeEl({ tagName: 'button', id: 'frame-btn', text: 'Frame Confirm', rect: { x: 15, y: 25, width: 60, height: 20 }, ownerDocument: iframeDoc });
  iframeDoc.body.children = [iframeBtn];
  const iframeEl = makeEl({ tagName: 'iframe', rect: { x: 200, y: 100, width: 300, height: 200 }, ownerDocument: doc });
  iframeEl.contentDocument = iframeDoc;

  doc.body.children = [mainBtn, textInput, fileInput, shadowHost, iframeEl];

  function FakeInput() {}
  FakeInput.prototype = {};
  function FakeTextarea() {}
  FakeTextarea.prototype = {};

  const sandbox = {
    window: {},
    document: doc,
    location: { href: 'https://example.com/test' },
    Node: { TEXT_NODE: 3 },
    CSS: { escape: (s) => String(s) },
    Event: MockEvent,
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextarea,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => listeners.push(fn) },
      },
    },
    Promise,
    Set,
    WeakMap,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    Date,
    RegExp,
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  };
  sandbox.window = sandbox;

  const code = readFileSync(join(root, 'kernel/control/content/a11y-tree.js'), 'utf8');
  vm.runInNewContext(code, sandbox);
  assert.equal(listeners.length, 1);

  const ask = (msg) => new Promise((resolve) => listeners[0](msg, {}, resolve));

  const treeRes = await ask({ type: 'AGENTLIMB_READ_PAGE', options: {} });
  assert.equal(treeRes.ok, true);
  assert.match(treeRes.tree, /- ref=1 button "Save"/);

  // String "ref=1", " 1 ", "#1", and numeric 1 must all resolve cleanly
  for (const variant of ['ref=1', '1', 1, ' ref : 1 ', '#1']) {
    const res = await ask({ type: 'AGENTLIMB_RESOLVE_REF', ref: variant });
    assert.equal(res.ok, true, `variant ${JSON.stringify(variant)} must resolve`);
    assert.equal(res.name, 'Save');
  }

  // Non-existent "ref=999" should NOT duplicate "ref=" in the error
  const miss = await ask({ type: 'AGENTLIMB_RESOLVE_REF', ref: 'ref=999' });
  assert.equal(miss.ok, false);
  assert.equal(miss.error, 'unknown ref 999 — call read_page/find again');

  // formInput accepts ref="ref=2"
  const formRes = await ask({ type: 'AGENTLIMB_FORM_INPUT', options: { ref: 'ref=2', value: 'Alice' } });
  assert.equal(formRes.ok, true);
  assert.equal(textInput.value, 'Alice');
  assert.deepEqual(textInput._events, ['input', 'change']);

  // tagFileInput accepts ref="ref=3"
  const tagRes = await ask({ type: 'AGENTLIMB_TAG_FILE_INPUT', options: { ref: 'ref=3', token: 'tok-1' } });
  assert.equal(tagRes.ok, true);
  assert.equal(fileInput.getAttribute('data-agentlimb-upload-target'), 'tok-1');

  // find traverses shadowRoot and same-origin iframe with accumulated frameOffset
  const shadowFind = await ask({ type: 'AGENTLIMB_FIND', options: { query: 'Shadow Submit' } });
  assert.equal(shadowFind.ok, true);
  assert.equal(shadowFind.count, 1);
  assert.equal(shadowFind.matches[0].name, 'Shadow Submit');

  const frameFind = await ask({ type: 'AGENTLIMB_FIND', options: { query: 'Frame Confirm' } });
  assert.equal(frameFind.ok, true);
  assert.equal(frameFind.count, 1);
  assert.equal(frameFind.matches[0].name, 'Frame Confirm');
  // Frame at (200, 100) + button at (15, 25) => (215, 125)
  assert.equal(frameFind.matches[0].rect.x, 215);
  assert.equal(frameFind.matches[0].rect.y, 125);
});

// ── 2. router.js: pageMessage honors timeoutMs instead of hanging 65s ────────
test('router pageMessage enforces timeoutMs when content script hangs', async () => {
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    tabs: {
      get: async (id) => ({ id, windowId: 1, active: true, url: 'https://example.com', status: 'complete' }),
      query: async () => [{ id: 1, windowId: 1, active: true, url: 'https://example.com', status: 'complete' }],
      sendMessage: () => new Promise(() => {}), // hangs forever
    },
  };
  try {
    const router = createRouter({ debugger: { status: () => ({}) }, pageMessageTimeoutMs: 60 });
    const started = Date.now();
    await assert.rejects(
      () => router.execute('read_page', { tabId: 1 }),
      /pageMessage\(AGENTLIMB_READ_PAGE\) timed out after (?:5\d|60)ms on tab 1/,
    );
    assert.ok(Date.now() - started < 500, 'must fail in ~60ms, not 65000ms');
  } finally {
    globalThis.chrome = prevChrome;
  }
});

// ── 3. bridge-client.js: per-tab lane isolation + non-blocking tab_close ───
test('bridge-client isolates tab lanes so a hung tab never blocks tab_close, ping, tabs_context, or other tabs', async (t) => {
  const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch, EventSource: globalThis.EventSource };
  const ports = BRIDGE_PORTS.slice(0, 1);
  const sources = new Map();
  const posts = [];
  const records = {
    [STORAGE_KEYS.pairedClients]: { a: { id: 'a', name: 'WorkBuddy', paired: true } },
    [STORAGE_KEYS.lastClient]: 'a',
  };
  globalThis.chrome = {
    runtime: { sendMessage: async () => {}, getURL: (p) => p },
    storage: {
      local: {
        get: async (key) => ({ [key]: records[key] }),
        set: async (patch) => { Object.assign(records, patch); },
      },
    },
    tabs: { create: async () => ({}), remove: async () => {} },
  };
  globalThis.EventSource = class {
    constructor(url) { sources.set(Number(new URL(url).port), this); }
    close() {}
  };
  globalThis.fetch = async (url, options) => {
    const port = Number(new URL(url).port);
    if (port !== ports[0]) throw new Error('no bridge');
    if (options?.body) posts.push(JSON.parse(options.body));
    return {
      ok: true,
      json: async () => (options?.body ? { ok: true } : { service: 'agentlimb-bridge', client: { id: 'a' } }),
    };
  };

  const hung101 = deferred();
  const startedOrder = [];
  const finishedOrder = [];
  const bridge = createBridgeClient({
    onToolCall: async ({ tool, args }) => {
      startedOrder.push(`${tool}:${args.tabId ?? 'none'}`);
      if (tool === 'javascript_eval' && args.tabId === 101) {
        await hung101.promise;
      }
      finishedOrder.push(`${tool}:${args.tabId ?? 'none'}`);
      return { ok: true, tool, tabId: args.tabId };
    },
  });
  t.after(() => { bridge.stop(); Object.assign(globalThis, saved); });

  await bridge.start();
  const emit = async (frame) => {
    sources.get(ports[0]).onmessage({ data: JSON.stringify(frame) });
    await tick();
  };
  sources.get(ports[0]).onopen();
  await emit({ t: WIRE.HELLO, client: { id: 'a', name: 'WorkBuddy' } });

  const callTool = (id, tool, args = {}) =>
    emit({ t: WIRE.TOOL_CALL, tool_use_id: id, tool, args, client_id: 'a' });

  // 1. Tab 101 hangs in javascript_eval, plus a second call queued behind it on tab 101
  await callTool('eval-101', 'javascript_eval', { tabId: 101, expression: 'new Promise(()=>{})' });
  await callTool('read-101', 'read_page', { tabId: 101 });

  // 2. While tab 101 is still hung, fire read_page(102), tab_close(102), tabs_context, ping, AND tab_close(101)
  await callTool('read-102', 'read_page', { tabId: 102 });
  await callTool('close-102', 'tab_close', { tabId: 102 });
  await callTool('ctx', 'tabs_context', {});
  await callTool('ping-1', 'ping', {});
  await callTool('close-101', 'tab_close', { tabId: 101 });

  await new Promise((r) => setTimeout(r, 25));

  // All 5 non-101 / control calls MUST already be completed while eval-101 & read-101 are still waiting!
  for (const id of ['read-102', 'close-102', 'ctx', 'ping-1', 'close-101']) {
    const res = posts.find((p) => p.tool_use_id === id);
    assert.ok(res && res.ok === true, `${id} must finish immediately without blocking behind hung tab 101`);
  }
  assert.equal(posts.find((p) => p.tool_use_id === 'eval-101'), undefined);
  assert.equal(posts.find((p) => p.tool_use_id === 'read-101'), undefined);
  // operating MUST still be true because eval-101 is still running!
  assert.equal(bridge.getStatus().operating, true);
  assert.equal(bridge.getStatus().busy, true);

  // Release tab 101: eval-101 finishes, then queued read-101 runs in order on tab 101 lane
  hung101.resolve();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(posts.find((p) => p.tool_use_id === 'eval-101')?.ok, true);
  assert.equal(posts.find((p) => p.tool_use_id === 'read-101')?.ok, true);
  assert.ok(
    finishedOrder.indexOf('javascript_eval:101') < finishedOrder.indexOf('read_page:101'),
    'same-tab lane calls must remain strictly ordered',
  );
  assert.equal(bridge.getStatus().busy, false);
});

// ── 4. debugger.js: attach enables Page/Runtime/Network concurrently ─────────
test('debugger attach enables Page, Runtime, and Network domains concurrently', async () => {
  const prevChrome = globalThis.chrome;
  const inflight = [];
  let maxConcurrent = 0;
  let current = 0;
  globalThis.chrome = {
    runtime: { lastError: null },
    debugger: {
      attach: (_t, _v, cb) => cb(),
      detach: (_t, cb) => cb(),
      onDetach: { addListener: () => {} },
      onEvent: { addListener: () => {} },
      sendCommand: (_t, method, _p, cb) => {
        if (method === 'Page.enable' || method === 'Runtime.enable' || method === 'Network.enable') {
          current += 1;
          maxConcurrent = Math.max(maxConcurrent, current);
          inflight.push(method);
          setTimeout(() => { current -= 1; cb({}); }, 15);
          return;
        }
        cb({});
      },
    },
  };
  try {
    const dbg = createDebuggerManager();
    await dbg.attach(7);
    assert.equal(maxConcurrent, 3, 'all 3 CDP domain enables must run concurrently');
    assert.deepEqual(inflight.sort(), ['Network.enable', 'Page.enable', 'Runtime.enable']);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

// ── 5. mcp-server.mjs: instructions forbid guessing email prefixes ───────────
test('mcp-server initialize instructions forbid browser name guessing and require tabs_context first', async () => {
  const proc = spawn(process.execPath, [join(root, 'host/mcp-server.mjs')], {
    env: { ...process.env, AGENTLIMB_BRIDGE_PORTS: String(TEST_BRIDGE_PORTS[9]) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const reply = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('timeout waiting for initialize')), 5000);
      proc.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const idx = buf.indexOf('\n');
        if (idx >= 0) {
          clearTimeout(timer);
          resolve(JSON.parse(buf.slice(0, idx)));
        }
      });
      proc.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'TestAgent' } },
      })}\n`);
    });
    const inst = reply.result?.instructions || '';
    assert.ok(!inst.includes('profile label, email prefix'), 'must not suggest guessing by email prefix');
    assert.ok(!inst.includes('browser: "work"'), 'must not encourage fabricated browser names');
    assert.match(inst, /ALWAYS call `tabs_context` or `ping` with NO `browser` argument first/i);
    assert.match(inst, /NEVER guess a `browser` name/i);
  } finally {
    proc.kill('SIGTERM');
  }
});

// ── 6. router.js: discarded tab wake-up + transient disconnect retry + navigate race ─
test('router wakes discarded tab via reload and retries transient Receiving end does not exist', async () => {
  const prevChrome = globalThis.chrome;
  let reloadCount = 0;
  let sendAttempts = 0;
  const tabState = { id: 10, windowId: 1, active: false, discarded: true, url: 'https://example.com', status: 'complete' };
  const listeners = new Set();

  globalThis.chrome = {
    tabs: {
      get: async () => ({ ...tabState }),
      query: async () => [{ ...tabState }],
      reload: async () => {
        reloadCount += 1;
        tabState.discarded = false;
        tabState.status = 'loading';
        setTimeout(() => {
          for (const fn of listeners) fn(10, { status: 'loading' });
          tabState.status = 'complete';
          for (const fn of listeners) fn(10, { status: 'complete' });
        }, 15);
      },
      sendMessage: async () => {
        sendAttempts += 1;
        if (sendAttempts === 1) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }
        return { ok: true, tree: '- ref=1 button "Go"', count: 1, truncated: false };
      },
      onUpdated: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
    },
  };

  try {
    const router = createRouter({ debugger: { status: () => ({}) }, pageMessageTimeoutMs: 3000 });
    const res = await router.execute('read_page', { tabId: 10 });
    assert.equal(res.ok, true);
    assert.equal(reloadCount, 1, 'discarded tab must be woken via chrome.tabs.reload');
    assert.equal(sendAttempts, 2, 'must retry once on transient Receiving end does not exist');
    assert.match(res.tree, /ref=1 button "Go"/);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('router navigate waits for real loading->complete instead of stale complete from old URL', async () => {
  const prevChrome = globalThis.chrome;
  const listeners = new Set();
  const tabState = { id: 20, windowId: 1, active: true, url: 'https://old.example/', status: 'complete' };
  let newLoadFinished = false;

  globalThis.chrome = {
    tabs: {
      get: async () => ({ ...tabState }),
      query: async () => [{ ...tabState }],
      update: async (_id, { url }) => {
        // Simulate Chrome returning before renderer switches away from old URL's complete status
        setTimeout(() => {
          tabState.status = 'loading';
          for (const fn of listeners) fn(20, { status: 'loading' });
          setTimeout(() => {
            tabState.url = url;
            tabState.status = 'complete';
            newLoadFinished = true;
            for (const fn of listeners) fn(20, { status: 'complete' });
          }, 30);
        }, 15);
        return { ...tabState };
      },
      onUpdated: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
    },
  };

  try {
    const router = createRouter({ debugger: { status: () => ({}) } });
    const res = await router.execute('navigate', { tabId: 20, url: 'https://new.example/submit' });
    assert.equal(res.ok, true);
    assert.equal(newLoadFinished, true, 'navigate must wait until the new URL finishes loading');
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('router surfaces withheld Site access permission clearly instead of misleading reload error', async () => {
  const prevChrome = globalThis.chrome;
  const tab = { id: 30, windowId: 1, active: true, url: 'https://example.com/page', status: 'complete', discarded: false };
  let sendCount = 0;

  globalThis.chrome = {
    permissions: {
      contains: async () => false,
      getAll: async () => ({ origins: [], permissions: ['tabs'] }),
    },
    tabs: {
      get: async () => ({ ...tab }),
      query: async () => [{ ...tab }],
      sendMessage: async () => {
        sendCount += 1;
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
    },
  };

  try {
    const router = createRouter({ debugger: { status: () => ({}) }, pageMessageTimeoutMs: 3000 });
    const ctx = await router.execute('tabs_context', {});
    assert.equal(ctx.siteAccessRestricted, true);
    assert.match(ctx.siteAccessHint, /On all sites/);
    await assert.rejects(
      () => router.execute('read_page', { tabId: 30 }),
      /host permission withheld for https:\/\/example\.com .*On all sites/i,
    );
    assert.equal(sendCount, 1, 'must fail fast without backoff retries when host permission is withheld');
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('router detects Chrome On-click withholding_permissions on fresh tab_new even when permissions API returns <all_urls>', async () => {
  const prevChrome = globalThis.chrome;
  const freshTab = { id: 40, windowId: 1, active: false, url: 'https://example.com/', status: 'complete', discarded: false, groupId: 9 };
  let sendCount = 0;

  globalThis.chrome = {
    permissions: {
      contains: async () => true,
      getAll: async () => ({ origins: ['<all_urls>'], permissions: ['tabs'] }),
    },
    tabGroups: {
      query: async () => [{ id: 9, title: 'AgentLimb', color: 'orange' }],
      update: async () => {},
    },
    tabs: {
      create: async () => ({ ...freshTab }),
      group: async () => 9,
      get: async () => ({ ...freshTab }),
      query: async () => [{ ...freshTab }],
      sendMessage: async () => {
        sendCount += 1;
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
    },
  };

  try {
    const router = createRouter({ debugger: { status: () => ({}) }, pageMessageTimeoutMs: 5000 });
    await router.execute('tab_new', { url: 'https://example.com/' });
    await assert.rejects(
      () => router.execute('read_page', { tabId: 40 }),
      /content script blocked on fresh tab 40 .*On click.*On all sites/i,
    );
    assert.equal(sendCount, 2, 'must fail fast after 1 quick retry instead of full backoff loop on fresh tab');
    const ctx = await router.execute('tabs_context', {});
    assert.equal(ctx.siteAccessRestricted, true);
    assert.match(ctx.siteAccessHint, /On all sites/);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

// ── 7. router.js: CDP isolated-world fallback for pre-reload tabs ─────────────
test('router falls back to CDP isolated world on pre-reload tab when content script is unreachable', async () => {
  const prevChrome = globalThis.chrome;
  const tab = { id: 55, windowId: 1, active: false, url: 'https://preloaded.example/watch', status: 'complete', discarded: false };
  let worldCreateCount = 0;
  let injectCount = 0;
  let nextContextId = 700;
  let failOnceWithDestroyed = true;
  const dispatched = [];

  globalThis.chrome = {
    permissions: {
      contains: async () => true,
      getAll: async () => ({ origins: ['<all_urls>'], permissions: ['tabs'] }),
    },
    tabs: {
      get: async () => ({ ...tab }),
      query: async () => [{ ...tab }],
      sendMessage: async () => {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
    },
  };

  const fakeDebugger = {
    status: () => ({ attachedTabs: [55] }),
    send: async (_tabId, method, params) => {
      if (method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'FRAME_MAIN' } } };
      }
      if (method === 'Page.createIsolatedWorld') {
        worldCreateCount += 1;
        return { executionContextId: ++nextContextId };
      }
      if (method === 'Runtime.evaluate') {
        if (params.expression === '// ax-script-body') {
          injectCount += 1;
          return { result: { type: 'undefined' } };
        }
        if (params.expression.startsWith('window.__agentlimbDispatch(')) {
          const msg = JSON.parse(params.expression.slice('window.__agentlimbDispatch('.length, -1));
          dispatched.push({ contextId: params.contextId, msg });
          if (msg.type === 'AGENTLIMB_READ_PAGE') {
            return { result: { value: { ok: true, tree: '- ref=1 button "Play"', count: 1, truncated: false } } };
          }
          if (msg.type === 'AGENTLIMB_FORM_INPUT') {
            if (failOnceWithDestroyed) {
              failOnceWithDestroyed = false;
              throw new Error('Runtime.evaluate: {"code":-32000,"message":"Execution context was destroyed."}');
            }
            return { result: { value: { ok: true, updated: true } } };
          }
        }
      }
      throw new Error(`unexpected CDP method: ${method}`);
    },
  };

  try {
    const router = createRouter({
      debugger: fakeDebugger,
      pageMessageTimeoutMs: 3000,
      loadAxScript: async () => '// ax-script-body',
    });

    const page = await router.execute('read_page', { tabId: 55 });
    assert.equal(page.ok, true);
    assert.match(page.tree, /ref=1 button "Play"/);
    assert.equal(worldCreateCount, 1);
    assert.equal(injectCount, 1);

    // Next call simulates context destroyed -> clears cache, re-creates world, retries once and succeeds
    const formRes = await router.execute('form_input', { tabId: 55, ref: 1, value: 'ok' });
    assert.equal(formRes.ok, true);
    assert.equal(formRes.updated, true);
    assert.equal(worldCreateCount, 2, 'must re-create isolated world once after Execution context was destroyed');
    assert.equal(injectCount, 2, 'must re-inject a11y script into new isolated world');
    assert.equal(dispatched.length, 3);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

// ── 10. bridge-server SSE disconnect grace window preserves in-flight TOOL_RESULT ──
test('bridge-server preserves in-flight tool result arriving over POST during SSE disconnect grace window', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'agentlimb-grace-'));
  const prevHome = process.env.HOME;
  process.env.HOME = tmpHome;
  const bridge = createBridge({
    clientId: 'test-grace-client',
    clientName: 'TestAI',
    ports: [19881, 19882],
    disconnectGraceMs: 400,
    heartbeatIntervalMs: 60000,
  });
  const port = await bridge.start();
  const ac = new AbortController();
  const token = 'browser-grace-token';
  try {
    const sse = await fetch(`http://127.0.0.1:${port}/events?b=${token}`, { signal: ac.signal });
    const reader = sse.body.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // retry + HELLO

    await fetch(`http://127.0.0.1:${port}/api/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: WIRE.GRANT, b: token, ok: true, name: 'TestAI', browser: { id: 'p1', label: 'Profile 1' } }),
    });

    const callPromise = bridge.callTool('javascript_eval', { expression: '1 + 1' }, 5000);

    // Read TOOL_CALL frame from SSE
    let buf = '';
    let toolUseId = null;
    while (!toolUseId) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (const line of buf.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        const frame = JSON.parse(line.slice(6));
        if (frame.t === WIRE.TOOL_CALL) toolUseId = frame.tool_use_id;
      }
    }
    assert.ok(toolUseId, 'must receive TOOL_CALL frame');

    // Simulate MV3 SSE stream dropping briefly before POST /api/message delivers TOOL_RESULT
    ac.abort();
    await new Promise((r) => setTimeout(r, 80));

    await fetch(`http://127.0.0.1:${port}/api/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: WIRE.TOOL_RESULT, b: token, tool_use_id: toolUseId, ok: true, result: { ok: true, result: 2 } }),
    });

    const outcome = await callPromise;
    assert.equal(outcome.result.result, 2);
    assert.equal(outcome.browser?.id, 'p1');
  } finally {
    ac.abort();
    bridge.stop();
    process.env.HOME = prevHome;
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

// ── 11. bridge-server heartbeat evicts silent zombie SSE connections ──────────
test('bridge-server heartbeat closes silent zombie SSE connections without PONG', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'agentlimb-zombie-'));
  const prevHome = process.env.HOME;
  process.env.HOME = tmpHome;
  const bridge = createBridge({
    clientId: 'test-zombie-client',
    clientName: 'TestAI',
    ports: [19883, 19884],
    disconnectGraceMs: 0,
    heartbeatIntervalMs: 40,
    heartbeatTimeoutMs: 90,
  });
  const port = await bridge.start();
  const ac = new AbortController();
  const token = 'browser-zombie-token';
  try {
    const sse = await fetch(`http://127.0.0.1:${port}/events?b=${token}`, { signal: ac.signal });
    const reader = sse.body.getReader();
    await reader.read();

    await fetch(`http://127.0.0.1:${port}/api/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ t: WIRE.GRANT, b: token, ok: true, name: 'TestAI', browser: { id: 'z1', label: 'Zombie' } }),
    });
    assert.equal(bridge.getActiveBrowser(), true);

    // Do not reply to PING; bridge should evict the stale connection automatically
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(bridge.getActiveBrowser(), false);
    assert.equal(bridge.listBrowsers().length, 0);
  } finally {
    ac.abort();
    bridge.stop();
    process.env.HOME = prevHome;
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

// ── 12. router upload_file waits briefly for dynamically mounted file inputs ──
test('router upload_file retries briefly until a dynamically mounted file input appears', async () => {
  const prevChrome = globalThis.chrome;
  const tab = { id: 77, url: 'https://example.com/upload', status: 'complete', discarded: false };
  globalThis.chrome = {
    tabs: {
      get: async () => ({ ...tab }),
      query: async () => [{ ...tab }],
      sendMessage: async () => ({ ok: true }),
    },
  };

  let evalAttempts = 0;
  const fakeDebugger = {
    status: () => ({ attachedTabs: [77] }),
    setFocusEmulation: async () => {},
    muteForControl: async () => {},
    send: async (_tabId, method) => {
      if (method === 'Runtime.evaluate') {
        evalAttempts += 1;
        return evalAttempts < 3 ? { result: { type: 'object', subtype: 'null' } } : { result: { objectId: 'obj-late-1' } };
      }
      if (method === 'Runtime.callFunctionOn') {
        return { result: { value: { tag: 'INPUT', type: 'file', multiple: true, accept: '' } } };
      }
      if (method === 'DOM.enable') return {};
      if (method === 'DOM.describeNode') return { node: { backendNodeId: 888 } };
      if (method === 'DOM.setFileInputFiles') return {};
      if (method === 'Runtime.releaseObject') return {};
      throw new Error(`unexpected CDP method: ${method}`);
    },
  };

  try {
    const router = createRouter({ debugger: fakeDebugger });
    const res = await router.execute('upload_file', {
      tabId: 77,
      selector: 'input[type="file"]',
      files: ['/tmp/late.png'],
      timeout: 1200,
    });
    assert.equal(res.ok, true);
    assert.equal(evalAttempts, 3);
  } finally {
    globalThis.chrome = prevChrome;
  }
});

// ── 13. router javascript_eval surfaces actionable timeout guidance ───────────
test('router javascript_eval surfaces actionable non-blocking guidance on timeout', async () => {
  const prevChrome = globalThis.chrome;
  const tab = { id: 78, url: 'https://example.com', status: 'complete', discarded: false };
  globalThis.chrome = {
    tabs: {
      get: async () => ({ ...tab }),
      query: async () => [{ ...tab }],
    },
  };

  let observedTimeout = null;
  const fakeDebugger = {
    status: () => ({ attachedTabs: [78] }),
    send: async (_tabId, method, params) => {
      if (method === 'Runtime.evaluate') {
        observedTimeout = params.timeout;
        throw new Error('CDP Runtime.evaluate timed out after 5000ms');
      }
      throw new Error(`unexpected CDP method: ${method}`);
    },
  };

  try {
    const router = createRouter({ debugger: fakeDebugger });
    await assert.rejects(
      () => router.execute('javascript_eval', { tabId: 78, expression: 'new Promise(() => {})', timeout: 2000 }),
      /javascript_eval timed out after 2000ms.*avoid long polling/i,
    );
    assert.equal(observedTimeout, 2000);
  } finally {
    globalThis.chrome = prevChrome;
  }
});
