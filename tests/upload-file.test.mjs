import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

import { normalizeUploadFiles, createBridge } from '../host/bridge-server.mjs';
import { WIRE, APP_VERSION, APP_BUILD } from '../kernel/shared/constants.js';
import { createRouter } from '../kernel/control/background/router.js';

function createRouterHarness({ multiple = true, found = true, tagOk = true } = {}) {
  const cdpCalls = [];
  const pageMessages = [];
  const focusCalls = [];
  const muteCalls = [];

  globalThis.chrome = {
    tabs: {
      get: async (id) => ({ id, windowId: 1, active: false, url: 'https://example.com/upload', status: 'complete' }),
      query: async () => [{ id: 42, windowId: 1, active: false, url: 'https://example.com/upload', status: 'complete' }],
      sendMessage: async (tabId, message) => {
        pageMessages.push({ tabId, message });
        if (message.type === 'AGENTLIMB_TAG_FILE_INPUT') {
          if (!tagOk) return { ok: false, error: `unknown ref ${message.options.ref}` };
          return { ok: true, multiple, accept: 'image/*' };
        }
        if (message.type === 'AGENTLIMB_UNTAG_FILE_INPUT') {
          return { ok: true };
        }
        return { ok: true };
      },
    },
  };

  let callFnCount = 0;
  let lastSetFiles = [];
  const dbg = {
    async setFocusEmulation(tabId, enabled) { focusCalls.push({ tabId, enabled }); },
    async muteForControl(tabId) { muteCalls.push(tabId); },
    restoreMute() {},
    status() { return { attachedTabs: [42] }; },
    async send(tabId, method, params = {}) {
      cdpCalls.push({ tabId, method, params });
      if (method === 'Runtime.evaluate') {
        return found
          ? { result: { type: 'object', subtype: 'node', objectId: 'obj-file-1' } }
          : { result: { type: 'object', subtype: 'null', value: null } };
      }
      if (method === 'Runtime.callFunctionOn') {
        callFnCount += 1;
        if (callFnCount === 1) {
          return { result: { value: { tag: 'INPUT', type: 'file', multiple, accept: 'image/*' } } };
        }
        return {
          result: {
            value: lastSetFiles.map((f) => ({ name: f.split('/').pop(), size: 123, type: 'image/jpeg' })),
          },
        };
      }
      if (method === 'DOM.enable') return {};
      if (method === 'DOM.describeNode') return { node: { backendNodeId: 777 } };
      if (method === 'DOM.setFileInputFiles') {
        lastSetFiles = params.files || [];
        return {};
      }
      if (method === 'Runtime.releaseObject') return {};
      return {};
    },
  };

  const router = createRouter({ debugger: dbg });
  return { router, cdpCalls, pageMessages, focusCalls, muteCalls };
}

test('normalizeUploadFiles resolves existing files, expands ~, and rejects invalid paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentlimb-upload-'));
  const prevHome = process.env.HOME;
  try {
    const f1 = join(dir, 'a.jpg');
    const f2 = join(dir, 'b.png');
    const subDir = join(dir, 'nested');
    writeFileSync(f1, 'img1');
    writeFileSync(f2, 'img2');
    mkdirSync(subDir);

    assert.deepEqual(normalizeUploadFiles([f1, f2]), [f1, f2]);
    assert.deepEqual(normalizeUploadFiles(f1), [f1]);

    process.env.HOME = dir;
    assert.deepEqual(normalizeUploadFiles(['~/a.jpg']), [f1]);
    assert.deepEqual(normalizeUploadFiles(['~\\a.jpg']), [f1]);
    assert.deepEqual(normalizeUploadFiles(['%USERPROFILE%\\a.jpg']), [f1]);
    assert.deepEqual(normalizeUploadFiles(['%userprofile%/b.png']), [f2]);
    assert.deepEqual(normalizeUploadFiles([`"${f1}"`]), [f1]);
    assert.deepEqual(normalizeUploadFiles([pathToFileURL(f2).href]), [f2]);

    assert.throws(() => normalizeUploadFiles([]), /non-empty files array/);
    assert.throws(() => normalizeUploadFiles([join(dir, 'missing.jpg')]), /file not found/);
    assert.throws(() => normalizeUploadFiles([subDir]), /not a regular file/);
  } finally {
    process.env.HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeUploadFiles blocks sensitive paths and symlinks pointing to secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentlimb-upload-sec-'));
  const prevHome = process.env.HOME;
  try {
    process.env.HOME = dir;
    const sshDir = join(dir, '.ssh');
    const awsDir = join(dir, '.aws');
    const limbDir = join(dir, '.agentlimb');
    const chromeDir = join(dir, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
    mkdirSync(sshDir, { recursive: true });
    mkdirSync(awsDir, { recursive: true });
    mkdirSync(limbDir, { recursive: true });
    mkdirSync(chromeDir, { recursive: true });

    const sshKey = join(sshDir, 'id_rsa');
    const awsCreds = join(awsDir, 'credentials');
    const bridgeToken = join(limbDir, 'bridge-8765.token');
    const cookies = join(chromeDir, 'Cookies');
    const envFile = join(dir, '.env');
    const envLocal = join(dir, '.env.local');
    const envExample = join(dir, '.env.example');
    const okPhoto = join(dir, 'cover.jpg');
    writeFileSync(sshKey, 'secret');
    writeFileSync(awsCreds, 'secret');
    writeFileSync(bridgeToken, 'secret');
    writeFileSync(cookies, 'secret');
    writeFileSync(envFile, 'SECRET=1');
    writeFileSync(envLocal, 'SECRET=1');
    writeFileSync(envExample, 'FOO=bar');
    writeFileSync(okPhoto, 'img');

    for (const blocked of [sshKey, '~/.ssh/id_rsa', awsCreds, bridgeToken, cookies, envFile, envLocal]) {
      assert.throws(() => normalizeUploadFiles([blocked]), /blocked sensitive path/, `must block ${blocked}`);
    }

    const evilLink = join(dir, 'innocent.jpg');
    symlinkSync(sshKey, evilLink);
    assert.throws(() => normalizeUploadFiles([evilLink]), /blocked sensitive path/, 'must block symlink to secret');

    const okLink = join(dir, 'link-cover.jpg');
    symlinkSync(okPhoto, okLink);
    assert.deepEqual(normalizeUploadFiles([okPhoto, envExample, okLink]), [okPhoto, envExample, okLink]);
  } finally {
    process.env.HOME = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('router upload_file sends CDP DOM.setFileInputFiles via selector in background without focus stealing', async () => {
  const { router, cdpCalls, focusCalls, muteCalls } = createRouterHarness({ multiple: true });
  const files = ['/tmp/01.jpg', '/tmp/02.jpg'];

  const res = await router.execute('upload_file', {
    tabId: 42,
    selector: 'input[type="file"][multiple]',
    files,
  });

  assert.equal(res.ok, true);
  assert.equal(res.count, 2);
  assert.deepEqual(res.files.map((f) => f.name), ['01.jpg', '02.jpg']);
  assert.equal(focusCalls.length, 1);
  assert.equal(focusCalls[0].enabled, true);
  assert.deepEqual(muteCalls, [42]);

  const setCall = cdpCalls.find((c) => c.method === 'DOM.setFileInputFiles');
  assert.ok(setCall, 'DOM.setFileInputFiles must be invoked');
  assert.deepEqual(setCall.params, { files, backendNodeId: 777 });
  assert.ok(cdpCalls.some((c) => c.method === 'DOM.enable'), 'DOM.enable must be called');
  assert.ok(cdpCalls.some((c) => c.method === 'Runtime.releaseObject' && c.params.objectId === 'obj-file-1'));
});

test('router upload_file supports ref tagging and always cleans up temporary attribute', async () => {
  const { router, cdpCalls, pageMessages } = createRouterHarness({ multiple: true });
  const files = ['/tmp/photo.jpg'];

  const res = await router.execute('upload_file', { tabId: 42, ref: 9, files });
  assert.equal(res.ok, true);
  assert.equal(res.target, 'ref=9');

  const tagMsg = pageMessages.find((m) => m.message.type === 'AGENTLIMB_TAG_FILE_INPUT');
  const untagMsg = pageMessages.find((m) => m.message.type === 'AGENTLIMB_UNTAG_FILE_INPUT');
  assert.ok(tagMsg, 'must tag ref element before CDP lookup');
  assert.equal(tagMsg.message.options.ref, 9);
  assert.ok(untagMsg, 'must untag ref element in finally');
  assert.equal(untagMsg.message.options.token, tagMsg.message.options.token);
  assert.ok(cdpCalls.some((c) => c.method === 'DOM.setFileInputFiles'));
});

test('router upload_file rejects multi-file upload on non-multiple input and still releases object/tag', async () => {
  const { router, cdpCalls, pageMessages } = createRouterHarness({ multiple: false });

  await assert.rejects(
    () => router.execute('upload_file', { tabId: 42, ref: 3, files: ['/tmp/1.jpg', '/tmp/2.jpg'] }),
    /does not accept multiple files/,
  );
  assert.ok(!cdpCalls.some((c) => c.method === 'DOM.setFileInputFiles'));
  assert.ok(cdpCalls.some((c) => c.method === 'Runtime.releaseObject'));
  assert.ok(pageMessages.some((m) => m.message.type === 'AGENTLIMB_UNTAG_FILE_INPUT'));
});

test('router upload_file reports clear error when target input is missing and works inside browser_batch', async () => {
  const missing = createRouterHarness({ found: false });
  await assert.rejects(
    () => missing.router.execute('upload_file', { tabId: 42, selector: 'input.nope', files: ['/tmp/1.jpg'] }),
    /file input not found/,
  );

  const batch = createRouterHarness({ multiple: true });
  const res = await batch.router.execute('browser_batch', {
    actions: [
      { tool: 'upload_file', args: { tabId: 42, files: ['/tmp/1.jpg', '/tmp/2.jpg'] } },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.results[0].count, 2);
});

test('bridge connectionStatus reports real extensionVersion and flags versionMismatch', async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'agentlimb-ver-'));
  const prevHome = process.env.HOME;
  process.env.HOME = tmpHome;
  const bridge = createBridge({ clientId: 'test-ver-client', clientName: 'TestAI', ports: [19876, 19877] });
  const port = await bridge.start();
  const ac = new AbortController();
  try {
    const token = 'browser-ver-token';
    const sse = await fetch(`http://127.0.0.1:${port}/events?b=${token}`, { signal: ac.signal });
    const reader = sse.body.getReader();
    await reader.read(); // drain initial retry + HELLO

    await fetch(`http://127.0.0.1:${port}/api/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        b: token,
        t: WIRE.GRANT,
        ok: true,
        name: 'TestAI',
        extensionVersion: '9.9.9-l99',
        browser: { id: 'Profile-test', label: 'Test Profile' },
      }),
    });

    const status = bridge.connectionStatus();
    assert.equal(status.hostVersion, `${APP_VERSION}-${APP_BUILD}`);
    assert.equal(status.extensionVersion, '9.9.9-l99');
    assert.equal(status.versionMismatch, true);
    assert.match(status.note, /Version mismatch detected/);
    reader.releaseLock();
  } finally {
    ac.abort();
    bridge.stop();
    process.env.HOME = prevHome;
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
