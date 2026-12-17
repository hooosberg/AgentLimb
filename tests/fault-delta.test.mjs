import test from 'node:test';
import assert from 'node:assert/strict';

import { FAULT_LAYERS, classifyAgentLimbFault, formatStructuredError } from '../kernel/shared/fault-layer.js';
import { computeStateDelta } from '../kernel/shared/state-delta.js';
import { createRouter } from '../kernel/control/background/router.js';

// ── 1. 4-layer structured fault classification ───────────────────────────────

test('classifyAgentLimbFault accurately separates all 4 browser fault layers', () => {
  const cases = [
    ['unknown ref 109 — call read_page/find again', 'computer', FAULT_LAYERS.AGENT_PROTOCOL, true],
    ['Target browser "ghost" not found. Connected: work', 'navigate', FAULT_LAYERS.AGENT_PROTOCOL, true],
    ['host permission withheld for https://example.com — Site access On click', 'read_page', FAULT_LAYERS.BROWSER_PERMISSION, false],
    ['tab is not an http(s)/file page: chrome://extensions', 'read_page', FAULT_LAYERS.BROWSER_PERMISSION, false],
    ['file:// access withheld — enable Allow access to file URLs', 'read_page', FAULT_LAYERS.BROWSER_PERMISSION, false],
    ['content script blocked on fresh tab 7 — Chrome Site access is likely set to "On click"', 'read_page', FAULT_LAYERS.BROWSER_PERMISSION, false],
    ['no browser connected to bridge', 'tabs_context', FAULT_LAYERS.BRIDGE_RUNTIME, true],
    ['browser busy; queued action expired without execution', 'computer', FAULT_LAYERS.BRIDGE_RUNTIME, true],
    ['pageMessage(AGENTLIMB_READ_PAGE) timed out after 8000ms on tab 5', 'read_page', FAULT_LAYERS.BRIDGE_RUNTIME, true],
    ['timeout after 10000ms waiting for visible', 'wait', FAULT_LAYERS.TARGET_PAGE, true],
    ['HTTP 429 Too Many Requests from upstream site', 'navigate', FAULT_LAYERS.TARGET_PAGE, true],
    ['javascript_eval timed out after 15000ms', 'javascript_eval', FAULT_LAYERS.TARGET_PAGE, true],
  ];

  for (const [msg, tool, expectedLayer, expectedRetryable] of cases) {
    const res = classifyAgentLimbFault(msg, tool);
    assert.equal(res.layer, expectedLayer, `wrong layer for "${msg}"`);
    assert.equal(res.retryable, expectedRetryable, `wrong retryable for "${msg}"`);
    assert.ok(res.hint.length > 10);
  }
});

test('formatStructuredError preserves original message and avoids double-prefixing', () => {
  const formatted = formatStructuredError('unknown ref 42 — call read_page/find again', 'computer');
  assert.match(formatted, /^\[agent_protocol\] unknown ref 42 — call read_page\/find again \| hint:/);
  assert.equal(formatStructuredError(formatted, 'computer'), formatted);
});

// ── 2. Lightweight state delta comparator ────────────────────────────────────

function makeDigest(overrides = {}) {
  return {
    ok: true,
    url: 'https://example.com/app',
    title: 'Example App',
    scrollX: 0,
    scrollY: 0,
    active: 'button("Submit")',
    inputHash: '',
    inputLen: 0,
    inputSensitive: false,
    dialogs: [],
    alerts: [],
    checkedCount: 0,
    nodeCount: 120,
    textLen: 800,
    textHash: 'abc123',
    ...overrides,
  };
}

test('computeStateDelta emits UNCHANGED_STATE when nothing changed', () => {
  const before = makeDigest();
  const after = makeDigest();
  const delta = computeStateDelta(before, after);
  assert.equal(delta.changed, false);
  assert.equal(delta.unchanged, true);
  assert.equal(delta.warning, 'UNCHANGED_STATE');
  assert.match(delta.summary, /UNCHANGED_STATE/);
});

test('computeStateDelta summarizes dialog, alert, scroll, DOM, and redacted password edits', () => {
  const before = makeDigest();
  const after = makeDigest({
    scrollY: 420,
    dialogs: ['Confirm Delete'],
    alerts: ['Rate limit warning'],
    nodeCount: 134,
    checkedCount: 1,
    inputHash: 'pw-hash-2',
    inputLen: 1,
    inputSensitive: true,
  });
  const delta = computeStateDelta(before, after);
  assert.equal(delta.changed, true);
  assert.equal(delta.warning, undefined);
  assert.match(delta.summary, /scroll\(y\+420\)/);
  assert.match(delta.summary, /input:changed\(redacted\)/);
  assert.match(delta.summary, /dialog\+:"Confirm Delete"/);
  assert.match(delta.summary, /alert:"Rate limit warning"/);
});

test('computeStateDelta reports navigation when content script context is destroyed mid-click', () => {
  const before = makeDigest({ url: 'https://example.com/login' });
  const delta = computeStateDelta(
    before,
    null,
    { url: 'https://example.com/login', status: 'complete' },
    { url: 'https://example.com/dashboard', status: 'loading' },
  );
  assert.equal(delta.changed, true);
  assert.match(delta.summary, /navigated->\/dashboard/);
});

// ── 3. Router integration with post-action delta & batch faultLayer ──────────

test('router attaches delta on mutating computer/form_input actions and flags UNCHANGED_STATE', async () => {
  const prevChrome = globalThis.chrome;
  let currentDigest = makeDigest();
  let mutateOnClick = false;

  globalThis.chrome = {
    tabs: {
      async get(id) {
        return { id, windowId: 1, url: currentDigest.url, title: currentDigest.title, active: true, status: 'complete' };
      },
      async query() {
        return [{ id: 10, windowId: 1, url: currentDigest.url, title: currentDigest.title, active: true, status: 'complete' }];
      },
      async sendMessage(_tabId, msg) {
        if (msg.type === 'AGENTLIMB_STATE_DIGEST') return { ...currentDigest };
        if (msg.type === 'AGENTLIMB_RESOLVE_REF') return { ok: true, x: 50, y: 60 };
        if (msg.type === 'AGENTLIMB_FORM_INPUT') {
          currentDigest = { ...currentDigest, inputHash: 'new-val', inputLen: 11, textLen: 811, textHash: 'xyz' };
          return { ok: true, value: 'hello world' };
        }
        return { ok: true };
      },
    },
    permissions: { async contains() { return true; } },
  };

  const dbg = {
    async send(_tabId, method) {
      if (method === 'Input.dispatchMouseEvent' && mutateOnClick) {
        currentDigest = { ...currentDigest, dialogs: ['Saved'], nodeCount: 128 };
      }
      return {};
    },
    async setFocusEmulation() {},
    async muteForControl() {},
    restoreMute() {},
    status() { return {}; },
  };

  try {
    const router = createRouter({ debugger: dbg, stateSettleMs: 0 });

    // 1. Ineffective click -> explicit UNCHANGED_STATE warning
    mutateOnClick = false;
    const noopClick = await router.execute('computer', { action: 'click', ref: 1 });
    assert.equal(noopClick.ok, true);
    assert.equal(noopClick.delta.changed, false);
    assert.equal(noopClick.delta.warning, 'UNCHANGED_STATE');

    // 2. Effective click -> concise delta summary
    mutateOnClick = true;
    const goodClick = await router.execute('computer', { action: 'click', ref: 1 });
    assert.equal(goodClick.ok, true);
    assert.equal(goodClick.delta.changed, true);
    assert.match(goodClick.delta.summary, /dialog\+:"Saved"/);
    assert.match(goodClick.delta.summary, /dom:\+8/);

    // 3. Hover should not attach noisy UNCHANGED_STATE warning
    mutateOnClick = false;
    const hoverRes = await router.execute('computer', { action: 'hover', ref: 1 });
    assert.equal(hoverRes.ok, true);
    assert.equal(hoverRes.delta, undefined);

    // 4. form_input returns delta showing input change
    const inputRes = await router.execute('form_input', { ref: 2, value: 'hello world' });
    assert.equal(inputRes.ok, true);
    assert.equal(inputRes.delta.changed, true);
    assert.match(inputRes.delta.summary, /input:\+11ch/);

    // 5. browser_batch failure includes structured faultLayer
    const batch = await router.execute('browser_batch', {
      actions: [{ tool: 'computer', args: { action: 'key' } }],
    });
    assert.equal(batch.ok, false);
    assert.equal(batch.results[0].faultLayer, FAULT_LAYERS.AGENT_PROTOCOL);
  } finally {
    globalThis.chrome = prevChrome;
  }
});
