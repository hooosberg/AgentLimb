#!/usr/bin/env node
/**
 * AgentLimb Long-Chain Complex Web SPA Benchmark (Real Chrome + Real MCP stdio)
 *
 * Measures end-to-end latency, MCP round-trips, and payload bytes across a
 * realistic "Creator Studio" complex SPA in a BACKGROUND tab (active: false,
 * DPR = 2 Retina):
 *   - 120+ background nav/table interactive elements (triggers read_page limit=100 truncation)
 *   - Framework-managed rich-text editor (contenteditable requiring beforeinput/insertText)
 *   - Dynamic dropdown with inner scrollable list (.dropdown-scroll)
 *   - Dynamic bottom modal ([role="dialog"]) for schedule & cover config
 *   - Closed Shadow DOM Web Component (<studio-publish-btn>) for final action
 *   - Retina 2x viewport screenshot verification
 *
 * Runs completely isolated on temporary ports, temporary HOME, and temporary
 * Chrome profile (never touches the user's daily Chrome or ~/.agentlimb).
 *
 * Usage:
 *   node scripts/longchain-bench.mjs [--mode auto|legacy|fast] [--json <out.json>]
 */

import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync,
  openSync, closeSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NODE = process.execPath;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1200/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const argValue = (flag, fallback = null) => {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
};
const MODE = argValue('--mode', 'auto');
const JSON_OUT = argValue('--json', null);
const ROUNDS = Math.max(1, Number(argValue('--rounds', '3')) || 3);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, timeout = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function freePorts(count = 7) {
  const servers = Array.from({ length: count }, () => createServer());
  try {
    for (const s of servers) {
      await new Promise((resolve, reject) => {
        s.once('error', reject);
        s.listen(0, '127.0.0.1', resolve);
      });
    }
    return servers.map((s) => s.address().port);
  } finally {
    for (const s of servers) await new Promise((resolve) => s.close(resolve));
  }
}

function buildComplexSpaHtml() {
  // 115 background nav & table buttons before the main form/modal so limit=100
  // on naive top-down read_page truncates newly appended modals at body bottom.
  const navButtons = Array.from({ length: 115 }, (_, i) =>
    `<button class="nav-chip" type="button" data-idx="${i}">频道工作台菜单项 #${i + 1}</button>`
  ).join('\n');

  const categories = [
    '日常随拍', '美食探店', '旅行Vlog', '萌宠日记', '家居改造',
    '职场成长', '读书笔记', '健身打卡', '摄影器材', '户外露营',
    '手工DIY', '数码测评', '人工智能与自动化', '独立开发',
  ];
  const catItems = categories.map((c, idx) =>
    `<div class="cat-item" role="option" data-cat="${c}" style="height:42px;line-height:42px;padding:0 12px;cursor:pointer;border-bottom:1px solid #eee;">${idx + 1}. ${c}</div>`
  ).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Creator Studio Complex SPA Benchmark</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 16px; background: #f6f7f9; color: #1f2329; }
  .nav-grid { display: flex; flex-wrap: wrap; gap: 4px; max-height: 110px; overflow: hidden; margin-bottom: 12px; }
  .nav-chip { font-size: 11px; padding: 2px 6px; background: #fff; border: 1px solid #ddd; border-radius: 4px; }
  .editor-card { background: #fff; padding: 16px; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,.08); max-width: 880px; }
  .row { margin-bottom: 12px; }
  label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; }
  input[type="text"] { width: 420px; padding: 8px; border: 1px solid #ccc; border-radius: 6px; }
  .rich-editor { min-height: 76px; border: 1px solid #bbb; border-radius: 6px; padding: 8px; background: #fafafa; }
  .dropdown-scroll { width: 280px; height: 110px; overflow-y: auto; border: 1px solid #999; background: #fff; border-radius: 6px; margin-top: 6px; }
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: center; justify-content: center; z-index: 999; }
  .modal-box { background: #fff; width: 460px; padding: 20px; border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.2); }
  .receipt { margin-top: 12px; padding: 10px; background: #e8f8ef; border: 1px solid #2ecc71; border-radius: 6px; font-weight: 600; }
</style>
</head>
<body>
  <header class="nav-grid" aria-label="Studio Navigation">
    ${navButtons}
  </header>

  <main class="editor-card">
    <h1 style="font-size:18px;margin:0 0 12px;">创作者投稿装配台（长链条复杂交互基准）</h1>

    <div class="row">
      <label for="video-title">稿件标题</label>
      <input id="video-title" type="text" placeholder="请输入稿件标题">
    </div>

    <div class="row">
      <label id="rich-lbl">富文本简介（Lexical/ProseMirror 状态机模拟：仅接受 beforeinput / execCommand / 真实输入）</label>
      <div id="rich-desc" class="rich-editor" contenteditable="true" role="textbox" aria-labelledby="rich-lbl"></div>
      <div style="font-size:12px;color:#666;margin-top:4px;">框架内部状态字数：<span id="framework-len">0</span></div>
    </div>

    <div class="row">
      <button id="btn-open-cat" type="button">展开分区下拉框</button>
      <span id="selected-cat" style="margin-left:8px;font-weight:600;">未选择</span>
      <div id="cat-popover" hidden>
        <div id="cat-scroll" class="dropdown-scroll" role="listbox" aria-label="分区列表">
          ${catItems}
        </div>
      </div>
    </div>

    <div class="row">
      <button id="btn-open-schedule" type="button">定时与封面高级设置</button>
      <span id="schedule-summary" style="margin-left:8px;color:#555;">未开启定时</span>
    </div>

    <div class="row">
      <button id="btn-counter" type="button">快速校验点 +1</button>
      <span id="counter-val">0</span>
    </div>

    <div class="row" id="publish-mount"></div>
    <div id="publish-receipt" class="receipt" hidden></div>
  </main>

  <div id="modal-root"></div>

  <script>
    // 1. Simulate Lexical / ProseMirror rich-text state machine:
    //    Direct mutation of el.textContent WITHOUT beforeinput/insertText leaves
    //    window.__editorState empty and reverts on blur/submit!
    window.__editorState = '';
    const rich = document.getElementById('rich-desc');
    const lenEl = document.getElementById('framework-len');
    rich.addEventListener('beforeinput', (e) => {
      const it = e.inputType || '';
      if (it === 'insertText' || it === 'insertFromPaste' || it === 'insertCompositionText') {
        const chunk = e.data ?? (e.clipboardData ? e.clipboardData.getData('text/plain') : '');
        if (e.target === rich && document.getSelection && document.getSelection().toString().length === window.__editorState.length && window.__editorState.length > 0) {
          window.__editorState = String(chunk || '');
        } else {
          window.__editorState += String(chunk || '');
        }
      } else if (it.startsWith('delete')) {
        window.__editorState = '';
      }
      setTimeout(() => {
        // Sync framework state after browser native edit / beforeinput settles
        window.__editorState = rich.innerText.replace(/\\n$/, '');
        lenEl.textContent = String(window.__editorState.length);
      }, 0);
    });

    // 2. Counter button for micro-bench
    let count = 0;
    document.getElementById('btn-counter').addEventListener('click', () => {
      count += 1;
      document.getElementById('counter-val').textContent = String(count);
    });

    // 3. Category popover + inner scrollable container
    document.getElementById('btn-open-cat').addEventListener('click', () => {
      document.getElementById('cat-popover').hidden = false;
    });
    document.getElementById('cat-scroll').addEventListener('click', (e) => {
      const item = e.target.closest('.cat-item');
      if (!item) return;
      window.__selectedCategory = item.dataset.cat;
      document.getElementById('selected-cat').textContent = item.dataset.cat;
      document.getElementById('cat-popover').hidden = true;
    });

    // 4. Dynamic Modal appended at end of body (after 120+ elements)
    document.getElementById('btn-open-schedule').addEventListener('click', () => {
      const root = document.getElementById('modal-root');
      root.innerHTML = \`
        <div class="modal-backdrop">
          <div class="modal-box" role="dialog" aria-label="定时与封面设置">
            <h2 style="margin:0 0 12px;font-size:16px;">定时与封面设置</h2>
            <div class="row">
              <label><input id="chk-schedule" type="checkbox"> 启用定时发布</label>
            </div>
            <div class="row">
              <label for="inp-schedule-time">定时发布时间</label>
              <input id="inp-schedule-time" type="text" placeholder="YYYY-MM-DD HH:mm" value="">
            </div>
            <div class="row">
              <label for="inp-tag">核心话题标签</label>
              <input id="inp-tag" type="text" placeholder="输入标签">
            </div>
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;">
              <button id="btn-modal-cancel" type="button">取消</button>
              <button id="btn-modal-confirm" type="button">确认定时配置</button>
            </div>
          </div>
        </div>
      \`;
      document.getElementById('btn-modal-cancel').addEventListener('click', () => { root.innerHTML = ''; });
      document.getElementById('btn-modal-confirm').addEventListener('click', () => {
        const enabled = document.getElementById('chk-schedule').checked;
        const time = document.getElementById('inp-schedule-time').value.trim();
        const tag = document.getElementById('inp-tag').value.trim();
        window.__scheduleConfig = { enabled, time, tag };
        document.getElementById('schedule-summary').textContent = enabled ? ('已排期: ' + time + ' #' + tag) : '未开启定时';
        root.innerHTML = '';
      });
    });

    // 5. Closed Shadow DOM publish Web Component (like <xhs-publish-btn>)
    class StudioPublishBtn extends HTMLElement {
      constructor() {
        super();
        const shadow = this.attachShadow({ mode: 'closed' });
        shadow.innerHTML = \`
          <style>
            button { background: #ff2442; color: #fff; border: 0; border-radius: 6px; padding: 10px 22px; font-size: 14px; font-weight: 600; cursor: pointer; }
          </style>
          <button id="inner-closed-submit" type="button">提交排期审核</button>
        \`;
        this._btn = shadow.getElementById('inner-closed-submit');
        this._btn.addEventListener('click', async () => {
          const payload = {
            title: document.getElementById('video-title').value.trim(),
            desc: window.__editorState,
            category: window.__selectedCategory || '',
            schedule: window.__scheduleConfig || null,
          };
          const res = await fetch('/api/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          window.__lastSubmitReceipt = data;
          const rec = document.getElementById('publish-receipt');
          rec.hidden = false;
          rec.textContent = data.ok
            ? ('排期提交成功: ' + data.id + ' | ' + payload.title + ' | 字数=' + payload.desc.length)
            : ('提交失败: ' + data.error);
        });
      }
    }
    customElements.define('studio-publish-btn', StudioPublishBtn);
    document.getElementById('publish-mount').appendChild(document.createElement('studio-publish-btn'));
  </script>
</body>
</html>`;
}

function startBenchServer() {
  const html = buildComplexSpaHtml();
  const submissions = [];
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (req.method === 'POST' && req.url === '/api/submit') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const ok = Boolean(
          body.title
          && body.desc && body.desc.length >= 10
          && body.category === '人工智能与自动化'
          && body.schedule?.enabled === true
          && body.schedule?.time === '2027-01-08 18:00'
          && body.schedule?.tag === 'AgentLimb'
        );
        const reply = ok
          ? { ok: true, id: `PUB-${1000 + submissions.length + 1}`, received: body }
          : { ok: false, error: `incomplete_fields: ${JSON.stringify(body)}` };
        if (ok) submissions.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/`, submissions, close: () => server.close() });
    });
  });
}

class McpClient {
  constructor(home, configPath) {
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
    this.nextId = 1;
    this.callCount = 0;
    this.payloadBytes = 0;
    this.slowCalls = [];
    const config = JSON.parse(readFileSync(configPath, 'utf8')).mcpServers.agentlimb;
    this.child = spawn(config.command, config.args, {
      env: { ...process.env, HOME: home, ...config.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString();
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id != null && this.pending.has(msg.id)) {
          this.pending.get(msg.id)(msg);
          this.pending.delete(msg.id);
        }
      }
    });
    this.child.stderr.on('data', (c) => { this.stderr += String(c); });
  }

  request(method, params = {}, timeoutMs = 45000) {
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeoutMs);
      this.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return p;
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async call(name, args = {}) {
    this.callCount += 1;
    const tCall = performance.now();
    const raw = await this.request('tools/call', { name, arguments: args });
    const dt = +(performance.now() - tCall).toFixed(1);
    if (dt > 200) this.slowCalls.push({ name, action: args?.action || null, dt });
    const serialized = JSON.stringify(raw?.result?.content || []);
    this.payloadBytes += Buffer.byteLength(serialized, 'utf8');
    const content = raw?.result?.content || [];
    const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const images = content.filter((c) => c.type === 'image');
    let json = null;
    try { json = JSON.parse(content.find((c) => c.type === 'text')?.text); } catch {}
    return { text, images, json, isError: !!raw?.result?.isError, bytes: Buffer.byteLength(serialized, 'utf8') };
  }

  resetCounters() {
    this.callCount = 0;
    this.payloadBytes = 0;
    this.slowCalls = [];
  }

  stop() {
    try { this.child.kill('SIGTERM'); } catch {}
  }
}

async function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('cdp connect failed'));
  });
  let id = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  return {
    send: (method, params = {}) => new Promise((res) => {
      const i = id++;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    }),
    close: () => ws.close(),
  };
}

/**
 * Legacy / Stepwise Multi-Turn Workflow (what an AI agent MUST do in v0.9.6):
 * Every dynamic UI transition forces separate MCP round trips, full-tree reads,
 * rich-text fallback typing, screenshot coordinate fallback for closed Shadow DOM, etc.
 */
async function runLegacyStepwiseWorkflow(mcp, siteUrl) {
  mcp.resetCounters();
  const t0 = performance.now();

  // Turn 1: open background tab (user keeps foreground tab undisturbed)
  const opened = await mcp.call('tab_new', { url: siteUrl, active: false });
  const tabId = opened.json?.tab?.id;

  // Turn 2: initial read_page (100-item top-down tree)
  await mcp.call('read_page', { tabId });

  // Turn 3: fill title via form_input
  await mcp.call('form_input', { tabId, selector: '#video-title', value: 'AgentLimb 长链条极速架构实测' });

  // Turn 4: attempt form_input on rich-text editor
  await mcp.call('form_input', {
    tabId,
    selector: '#rich-desc',
    value: '这是一段用于验证现代富文本状态机写入速度与准确性的长链条测试简介内容。',
  });

  // Turn 5: check if rich-text editor state actually accepted form_input; if 0 (v0.9.6), fallback to click + type
  const richCheck = await mcp.call('javascript_eval', { tabId, expression: 'window.__editorState.length' });
  if (!richCheck.json?.result) {
    // Turn 6: fallback click + CDP insertText
    await mcp.call('computer', {
      tabId,
      action: 'type',
      selector: '#rich-desc',
      text: '这是一段用于验证现代富文本状态机写入速度与准确性的长链条测试简介内容。',
    });
  }

  // Turn 7: open category dropdown
  await mcp.call('computer', { tabId, action: 'click', selector: '#btn-open-cat' });

  // Turn 8: find target category inside dropdown
  const catFound = await mcp.call('find', { tabId, query: '人工智能与自动化' });
  const catRef = catFound.json?.matches?.[0]?.ref;

  // Turn 9: click category option (triggers scrollIntoView + double rAF in background tab!)
  await mcp.call('computer', { tabId, action: 'click', ref: catRef });

  // Turn 10: click button to open dynamic schedule modal
  const modalClick = await mcp.call('computer', { tabId, action: 'click', selector: '#btn-open-schedule' });

  // Turn 11: read_page (in v0.9.6, top 115 nav buttons truncate the modal at limit=100!)
  const afterModalRead = await mcp.call('read_page', { tabId });
  let confirmRef = null;
  if (!/确认定时配置/.test(afterModalRead.json?.tree || '')) {
    // Turn 12: forced extra find() because top-down read_page truncated the modal
    const foundConfirm = await mcp.call('find', { tabId, query: '确认定时配置' });
    confirmRef = foundConfirm.json?.matches?.[0]?.ref;
  }

  // Turn 13 & 14 & 15: fill modal checkbox, time, tag
  await mcp.call('form_input', { tabId, selector: '#chk-schedule', value: true });
  await mcp.call('form_input', { tabId, selector: '#inp-schedule-time', value: '2027-01-08 18:00' });
  await mcp.call('form_input', { tabId, selector: '#inp-tag', value: 'AgentLimb' });

  // Turn 16: confirm modal
  if (confirmRef != null) {
    await mcp.call('computer', { tabId, action: 'click', ref: confirmRef });
  } else {
    await mcp.call('computer', { tabId, action: 'click', selector: '#btn-modal-confirm' });
  }

  // Turn 17: try to find "提交排期审核" (inside closed Shadow DOM!)
  const pubFind = await mcp.call('find', { tabId, query: '提交排期审核' });
  if (pubFind.json?.matches?.length) {
    await mcp.call('computer', { tabId, action: 'click', ref: pubFind.json.matches[0].ref });
  } else {
    // Closed Shadow DOM blind spot in v0.9.6: must take screenshot + locate host bounding box + coordinate click
    await mcp.call('computer', { tabId, action: 'screenshot' });
    const hostRect = await mcp.call('javascript_eval', {
      tabId,
      expression: '(() => { const r = document.querySelector("studio-publish-btn").getBoundingClientRect(); return { x: Math.round(r.left + 60), y: Math.round(r.top + 20) }; })()',
    });
    await mcp.call('computer', {
      tabId,
      action: 'click',
      x: hostRect.json.result.x,
      y: hostRect.json.result.y,
    });
  }

  // Wait for receipt & final verification screenshot + close tab
  const waited = await mcp.call('wait', { tabId, condition: 'page_contains', text: '排期提交成功', timeout: 5000 });
  const finalShot = await mcp.call('computer', { tabId, action: 'screenshot' });
  await mcp.call('tab_close', { tabId });

  const engineMs = performance.now() - t0;
  const turns = mcp.callCount;
  const bytes = mcp.payloadBytes;
  const slowCalls = [...mcp.slowCalls];
  return {
    ok: waited.json?.ok === true,
    engineMs,
    turns,
    payloadKB: +(bytes / 1024).toFixed(1),
    shotKB: finalShot.images[0]?.data ? +(Buffer.byteLength(finalShot.images[0].data, 'utf8') / 1024).toFixed(1) : 0,
    slowCalls,
    // Realistic end-to-end wall-clock when driven by an LLM (2.2s avg inference RTT per turn)
    realisticAgentMs_2200: +(engineMs + turns * 2200).toFixed(1),
  };
}

/**
 * Fast-Path Compound Workflow (enabled by v0.9.7 optimizations):
 *   - Turn 1: tab_new (background)
 *   - Turn 2: single semantic browser_batch executing the entire 10-step complex SPA
 *             assembly (title + framework rich-text + dropdown open + inner scroll & semantic option click
 *             + schedule modal open + modal inputs + semantic confirm + closed Shadow DOM semantic click
 *             + wait receipt + 1:1 CSS viewport screenshot)!
 *   - Turn 3: tab_close
 */
async function runFastCompoundWorkflow(mcp, siteUrl) {
  mcp.resetCounters();
  const t0 = performance.now();

  // Turn 1: open background tab
  const opened = await mcp.call('tab_new', { url: siteUrl, active: false });
  const tabId = opened.json?.tab?.id;

  // Turn 2: compound semantic browser_batch (1 round-trip instead of 16+!)
  const batchRes = await mcp.call('browser_batch', {
    actions: [
      { tool: 'form_input', args: { tabId, selector: '#video-title', value: 'AgentLimb 长链条极速架构实测' } },
      { tool: 'form_input', args: { tabId, selector: '#rich-desc', value: '这是一段用于验证现代富文本状态机写入速度与准确性的长链条测试简介内容。' } },
      { tool: 'computer', args: { tabId, action: 'click', text: '展开分区下拉框', role: 'button' } },
      { tool: 'computer', args: { tabId, action: 'scroll', selector: '#cat-scroll', deltaY: 380 } },
      { tool: 'computer', args: { tabId, action: 'click', text: '人工智能与自动化', role: 'option' } },
      { tool: 'computer', args: { tabId, action: 'click', text: '定时与封面高级设置', role: 'button' } },
      { tool: 'form_input', args: { tabId, selector: '#chk-schedule', value: true } },
      { tool: 'form_input', args: { tabId, selector: '#inp-schedule-time', value: '2027-01-08 18:00' } },
      { tool: 'form_input', args: { tabId, selector: '#inp-tag', value: 'AgentLimb' } },
      { tool: 'computer', args: { tabId, action: 'click', text: '确认定时配置', role: 'button' } },
      { tool: 'computer', args: { tabId, action: 'click', text: '提交排期审核', role: 'button' } },
      { tool: 'wait', args: { tabId, condition: 'page_contains', text: '排期提交成功', timeout: 5000 } },
      { tool: 'computer', args: { tabId, action: 'screenshot' } },
    ],
  });

  // Turn 3: close tab cleanly
  await mcp.call('tab_close', { tabId });

  const engineMs = performance.now() - t0;
  const turns = mcp.callCount;
  const bytes = mcp.payloadBytes;
  const results = batchRes.json?.results || [];
  const waitStep = results.find((r) => r.tool === 'wait');
  const shotStep = results.find((r) => r.tool === 'computer' && r.image?.data);
  const shotKB = shotStep?.image?.data
    ? +(Buffer.byteLength(shotStep.image.data, 'utf8') / 1024).toFixed(1)
    : (batchRes.images?.[0]?.data ? +(Buffer.byteLength(batchRes.images[0].data, 'utf8') / 1024).toFixed(1) : 0);

  return {
    ok: batchRes.json?.ok === true && waitStep?.ok === true,
    error: batchRes.json?.ok === false ? JSON.stringify(results[results.length - 1]) : null,
    engineMs,
    turns,
    payloadKB: +(bytes / 1024).toFixed(1),
    shotKB,
    realisticAgentMs_2200: +(engineMs + turns * 2200).toFixed(1),
  };
}

/**
 * Micro-benchmarks for pure physical engine speed (identical tool calls before vs after):
 *   M1: 5x single background clicks (`computer(click, selector)`)
 *   M2: 10-step `browser_batch` (clicks + inputs) in background tab
 *   M3: Retina DPR=2 `computer(screenshot)` latency & KB
 *   M4: Modal open -> check whether modal elements are visible immediately (inline delta or read_page)
 */
async function runMicroBenchmarks(mcp, siteUrl, cdpPort) {
  const opened = await mcp.call('tab_new', { url: siteUrl, active: false });
  const tabId = opened.json?.tab?.id;

  // Emulate 2x Retina display on this background target via browser CDP so screenshot DPR=2 is deterministic
  const targets = (await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`, 2500)) || [];
  const bgTarget = targets.find((t) => t.type === 'page' && t.url === siteUrl && t.title.includes('Creator Studio'));
  let pageCdp = null;
  if (bgTarget?.webSocketDebuggerUrl) {
    pageCdp = await cdpConnect(bgTarget.webSocketDebuggerUrl);
    await pageCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 900, deviceScaleFactor: 2, mobile: false,
    });
  }

  // Warm up debugger attach once (since persistent attach is amortized across steps)
  await mcp.call('computer', { tabId, action: 'click', selector: '#btn-counter' });

  // M1: 5 sequential single clicks in background tab
  const tClick0 = performance.now();
  for (let i = 0; i < 5; i++) {
    await mcp.call('computer', { tabId, action: 'click', selector: '#btn-counter' });
  }
  const bg5ClicksMs = +(performance.now() - tClick0).toFixed(1);

  // M2: 10-step browser_batch in background tab
  const batchActions = [];
  for (let i = 0; i < 8; i++) {
    batchActions.push({ tool: 'computer', args: { tabId, action: 'click', selector: '#btn-counter' } });
  }
  batchActions.push({ tool: 'form_input', args: { tabId, selector: '#video-title', value: 'Batch Micro Test' } });
  batchActions.push({ tool: 'computer', args: { tabId, action: 'click', selector: '#btn-counter' } });
  const tBatch0 = performance.now();
  const bRes = await mcp.call('browser_batch', { actions: batchActions });
  const bg10BatchMs = +(performance.now() - tBatch0).toFixed(1);

  // M3: Retina 2x Screenshot latency & size
  const tShot0 = performance.now();
  const shotRes = await mcp.call('computer', { tabId, action: 'screenshot' });
  const shotMs = +(performance.now() - tShot0).toFixed(1);
  const shotKB = shotRes.images[0]?.data
    ? +(Buffer.byteLength(shotRes.images[0].data, 'utf8') / 1024).toFixed(1)
    : 0;

  // M4: Modal visibility + Closed Shadow DOM + Rich-Text capability probes
  const richWrite = await mcp.call('form_input', { tabId, selector: '#rich-desc', value: 'RichTextProbe12345' });
  const richLen = await mcp.call('javascript_eval', { tabId, expression: 'window.__editorState.length' });
  const modalOpen = await mcp.call('computer', { tabId, action: 'click', selector: '#btn-open-schedule' });
  const inlineDialogRefs = Array.isArray(modalOpen.json?.delta?.dialogInteractive)
    ? modalOpen.json.delta.dialogInteractive.length
    : 0;
  const modalRead = await mcp.call('read_page', { tabId });
  const modalVisibleInTop100 = /确认定时配置/.test(modalRead.json?.tree || '');
  const diffRead = await mcp.call('read_page', { tabId, mode: 'diff' }).catch(() => ({ isError: true }));
  const closedFind = await mcp.call('find', { tabId, query: '提交排期审核' });

  if (pageCdp) pageCdp.close();
  await mcp.call('tab_close', { tabId });

  return {
    bg5ClicksMs,
    bgSingleClickAvgMs: +(bg5ClicksMs / 5).toFixed(1),
    bg10BatchMs,
    batchOk: bRes.json?.ok === true,
    retinaShotMs: shotMs,
    retinaShotKB: shotKB,
    capabilities: {
      richTextFormInputWorks: (richLen.json?.result || 0) >= 18 && !richWrite.isError,
      inlineDialogRefsCount: inlineDialogRefs,
      modalVisibleInDefaultReadPage: modalVisibleInTop100,
      diffReadBytes: !diffRead.isError ? diffRead.bytes : null,
      fullReadBytes: modalRead.bytes,
      closedShadowDomVisible: (closedFind.json?.matches?.length || 0) > 0,
    },
  };
}

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : +((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1);
}

async function main() {
  const chromePath = CHROME_CANDIDATES.find((p) => p && existsSync(p));
  if (!chromePath) throw new Error('Chrome binary not found');

  const work = mkdtempSync(join(tmpdir(), 'agentlimb-longbench-'));
  const extDir = join(work, 'extension');
  const homeDir = join(work, 'home');
  const profileDir = join(work, 'profile');
  mkdirSync(homeDir, { recursive: true });

  const [cdpPort, ...bridgePorts] = await freePorts(7);
  let site = null;
  let mcp = null;
  let chrome = null;
  let chromeLog = null;

  try {
    cpSync(ROOT, extDir, {
      recursive: true,
      filter: (src) => !src.includes('/.git') && !src.includes('/dist') && !src.includes('/website') && !src.includes('/忽略上传'),
    });
    const constPath = join(extDir, 'kernel/shared/constants.js');
    const src = readFileSync(constPath, 'utf8');
    writeFileSync(constPath, src.replace(
      /export const BRIDGE_PORTS = \[[^\]]+\];/,
      `export const BRIDGE_PORTS = [${bridgePorts.join(', ')}];`,
    ));

    const env = { ...process.env, HOME: homeDir, USERPROFILE: homeDir };
    const cli = join(extDir, 'bin/agentlimb.mjs');
    execFileSync(NODE, [cli, 'install', '--client-name', 'BenchAgent', '--client-kind', 'bench'], { env });
    const cfg = execFileSync(NODE, [cli, 'config', '--client-name', 'BenchAgent', '--client-kind', 'bench'], { env, encoding: 'utf8' });
    const cfgPath = join(work, 'mcp.json');
    writeFileSync(cfgPath, cfg);

    site = await startBenchServer();
    mcp = new McpClient(homeDir, cfgPath);
    await mcp.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'BenchAgent', version: '1.0.0' },
    });
    mcp.notify('notifications/initialized');

    let bridgePort = null;
    for (let i = 0; i < 40; i++) {
      const m = mcp.stderr.match(/bridge on 127\.0\.0\.1:(\d+)/);
      if (m) { bridgePort = Number(m[1]); break; }
      await sleep(100);
    }
    if (!bridgePort) throw new Error(`Bridge failed to start: ${mcp.stderr}`);

    chromeLog = openSync(join(work, 'chrome.log'), 'w');
    chrome = spawn(chromePath, [
      `--user-data-dir=${profileDir}`,
      `--load-extension=${extDir}`,
      `--remote-debugging-port=${cdpPort}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      '--disable-gpu',
      '--force-device-scale-factor=2',
      '--window-size=1280,900',
      'about:blank',
    ], { detached: true, stdio: ['ignore', 'ignore', chromeLog] });
    chrome.unref();

    // Wait for auto-trust connection (D15 default autoTrust is ON!)
    let connected = false;
    for (let i = 0; i < 80; i++) {
      const h = await fetchJson(`http://127.0.0.1:${bridgePort}/health`);
      if (h?.activeBrowser) { connected = true; break; }
      await sleep(150);
    }
    if (!connected) throw new Error('Extension did not connect to isolated bridge');

    await mcp.call('ping');

    // 1. Micro-benchmarks
    const micro = await runMicroBenchmarks(mcp, site.url, cdpPort);

    // 2. Stepwise Workflow (ROUNDS runs)
    const legacyRuns = [];
    for (let r = 0; r < ROUNDS; r++) {
      legacyRuns.push(await runLegacyStepwiseWorkflow(mcp, site.url));
    }

    // 3. Fast Compound Workflow (if supported or requested)
    let fastRuns = [];
    const probeFast = MODE === 'legacy' ? null : await runFastCompoundWorkflow(mcp, site.url).catch((e) => ({ ok: false, error: e.message }));
    if (probeFast?.ok) {
      fastRuns.push(probeFast);
      for (let r = 1; r < ROUNDS; r++) {
        fastRuns.push(await runFastCompoundWorkflow(mcp, site.url));
      }
    }

    const summary = {
      timestamp: new Date().toISOString(),
      rounds: ROUNDS,
      micro,
      stepwiseWorkflow: {
        allPassed: legacyRuns.every((r) => r.ok),
        medianEngineMs: +median(legacyRuns.map((r) => r.engineMs)).toFixed(1),
        turns: legacyRuns[0]?.turns || 0,
        payloadKB: legacyRuns[0]?.payloadKB || 0,
        shotKB: legacyRuns[0]?.shotKB || 0,
        medianRealisticAgentMs_2200: +median(legacyRuns.map((r) => r.realisticAgentMs_2200)).toFixed(1),
        raw: legacyRuns.map((r) => ({ ok: r.ok, engineMs: +r.engineMs.toFixed(1), turns: r.turns, slowCalls: r.slowCalls })),
      },
      fastCompoundWorkflow: fastRuns.length ? {
        allPassed: fastRuns.every((r) => r.ok),
        medianEngineMs: +median(fastRuns.map((r) => r.engineMs)).toFixed(1),
        turns: fastRuns[0]?.turns || 0,
        payloadKB: fastRuns[0]?.payloadKB || 0,
        shotKB: fastRuns[0]?.shotKB || 0,
        medianRealisticAgentMs_2200: +median(fastRuns.map((r) => r.realisticAgentMs_2200)).toFixed(1),
        raw: fastRuns.map((r) => ({ ok: r.ok, engineMs: +r.engineMs.toFixed(1), turns: r.turns })),
      } : { supported: false, probeError: probeFast?.error || 'skipped' },
      serverVerifiedSubmissions: site.submissions.length,
    };

    console.log(JSON.stringify(summary, null, 2));
    if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(summary, null, 2) + '\n');
  } finally {
    mcp?.stop();
    site?.close();
    if (chrome?.pid) {
      try { process.kill(-chrome.pid, 'SIGKILL'); } catch {}
      try { chrome.kill('SIGKILL'); } catch {}
    }
    if (chromeLog != null) { try { closeSync(chromeLog); } catch {} }
    await sleep(250);
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[longchain-bench] FAILED:', err);
  process.exit(1);
});
