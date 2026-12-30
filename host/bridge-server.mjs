/**
 * AgentLimb local bridge (host side)
 *
 * A tiny zero-dependency HTTP+SSE server that lives INSIDE the MCP host
 * process (spawned by the AI agent over stdio). It is the meeting point
 * between the agent and the browser extension:
 *
 *   AI agent ──stdio── MCP server ──this bridge── SSE/POST ── extension
 *
 * Responsibilities:
 *   - port discovery (first free port in BRIDGE_PORTS)
 *   - SSE fan-out to browser extension(s), one "active" authorized browser
 *   - trust registry, persisted at ~/.agentlimb/trust-<hash>.json
 *   - tool_call / tool_result correlation with timeouts
 *   - user-message relay (panel chat → agent) and stop signals
 */

import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, rmSync, statSync, realpathSync, chmodSync } from 'node:fs';
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';

import { BRIDGE_HOST, HOME_DIR_NAME, APP_VERSION, APP_BUILD, WIRE, resolveBridgePorts } from '../kernel/shared/constants.js';
import { classifyAgentLimbFault } from '../kernel/shared/fault-layer.js';

export function agentlimbHome() {
  return join(process.env.HOME || process.env.USERPROFILE || homedir(), HOME_DIR_NAME);
}

export function bridgeTokenPath(port) {
  return join(agentlimbHome(), `bridge-${port}.token`);
}

function isExtensionOrigin(origin) {
  return typeof origin === 'string' && /^chrome-extension:\/\/[a-z0-9-]+$/i.test(origin.trim());
}

function isAllowedHost(hostHeader, activePort) {
  if (typeof hostHeader !== 'string' || !activePort) return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `127.0.0.1:${activePort}` || h === `localhost:${activePort}` || h === `[::1]:${activePort}`;
}

function isJsonContentType(header) {
  return typeof header === 'string' && /^application\/json(?:\s*;|$)/i.test(header.trim());
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function writeSecretFile(file, value) {
  mkdirSync(agentlimbHome(), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, value, { mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch (_) { /* ignore on platforms without POSIX modes */ }
  try {
    renameSync(temp, file);
  } catch (_) {
    try {
      writeFileSync(file, value, { mode: 0o600 });
    } finally {
      try { rmSync(temp, { force: true }); } catch { /* ignore */ }
    }
  }
  try {
    chmodSync(file, 0o600);
  } catch (_) { /* ignore on platforms without POSIX modes */ }
}

const SENSITIVE_DIR_SEGMENTS = [
  '/.ssh/',
  '/.aws/',
  '/.gnupg/',
  '/.kube/',
  '/.config/gcloud/',
  '/.azure/',
  '/.agentlimb/',
  '/library/keychains/',
  '/library/cookies/',
  '/library/safari/',
  '/library/application support/google/chrome/',
  '/library/application support/bravesoftware/',
  '/library/application support/chromium/',
  '/library/application support/microsoft edge/',
  '/library/application support/arc/',
  '/.config/google-chrome/',
  '/.config/chromium/',
  '/.config/bravesoftware/',
  '/.config/microsoft-edge/',
  '/.mozilla/firefox/',
  '/appdata/local/google/chrome/',
  '/appdata/local/microsoft/edge/',
  '/appdata/local/bravesoftware/',
  '/appdata/roaming/mozilla/firefox/',
];

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);

const SAFE_ENV_SUFFIXES = ['.example', '.sample', '.template', '.dist'];

const SENSITIVE_SYSTEM_PATHS = [
  '/etc/shadow',
  '/etc/master.passwd',
  '/etc/sudoers',
  '/private/etc/shadow',
  '/private/etc/master.passwd',
  '/private/etc/sudoers',
];

function isSensitiveUploadPath(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/').toLowerCase();
  if (!normalized) return false;
  if (normalized.startsWith('/proc/') || normalized.startsWith('/sys/')) return true;
  for (const sysPath of SENSITIVE_SYSTEM_PATHS) {
    if (normalized === sysPath || normalized.startsWith(`${sysPath}/`)) return true;
  }
  if (normalized.includes('/.docker/config.json')) return true;
  for (const seg of SENSITIVE_DIR_SEGMENTS) {
    if (normalized.includes(seg)) return true;
  }
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base.startsWith('.env.') && !SAFE_ENV_SUFFIXES.some((s) => base.endsWith(s))) return true;
  return false;
}

const MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024;

async function readRequestBody(req, limitBytes = MAX_HTTP_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      const err = new Error('request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Resolve and verify local file paths for `upload_file` on the host before
 * forwarding to the browser extension (which calls CDP DOM.setFileInputFiles).
 * Supports macOS/Linux/Windows paths, `~/` & `~\`, `%USERPROFILE%`, and `file://` URLs.
 */
export function normalizeUploadFiles(input) {
  const list = typeof input === 'string' ? [input] : input;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('upload_file requires a non-empty files array of local file paths');
  }
  const home = process.env.HOME || process.env.USERPROFILE || homedir();
  return list.map((raw) => {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new Error('upload_file: every file path must be a non-empty string');
    }
    let candidate = raw.trim();
    if (
      candidate.length >= 2
      && ((candidate.startsWith('"') && candidate.endsWith('"')) || (candidate.startsWith("'") && candidate.endsWith("'")))
    ) {
      candidate = candidate.slice(1, -1).trim();
    }
    if (/^file:\/\//i.test(candidate)) {
      try {
        candidate = fileURLToPath(candidate);
      } catch (_) {
        throw new Error(`upload_file: invalid file URL: ${candidate}`);
      }
    }
    let expanded = candidate;
    if (/^~([\\/]|$)/.test(expanded)) {
      expanded = join(home, expanded.slice(2));
    } else if (/^%USERPROFILE%([\\/]|$)/i.test(expanded)) {
      const rest = expanded.slice('%USERPROFILE%'.length).replace(/^[\\/]+/, '');
      expanded = join(home, rest);
    }
    const abs = resolve(expanded);
    let st;
    try {
      st = statSync(abs);
    } catch (_) {
      throw new Error(`upload_file: file not found: ${abs}`);
    }
    if (!st.isFile()) {
      throw new Error(`upload_file: path is not a regular file: ${abs}`);
    }
    let realAbs = abs;
    try {
      realAbs = realpathSync(abs);
    } catch (_) {
      throw new Error(`upload_file: cannot resolve real path: ${abs}`);
    }
    if (isSensitiveUploadPath(abs) || isSensitiveUploadPath(realAbs)) {
      throw new Error(`upload_file: blocked sensitive path: ${raw.trim()}`);
    }
    return abs;
  });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, value) {
  mkdirSync(agentlimbHome(), { recursive: true });
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, payload);
  try {
    renameSync(temp, file);
  } catch (_) {
    // Windows may throw EPERM/EACCES on renameSync when the target file is
    // briefly held open by an indexer or concurrent reader. Fall back safely.
    try { writeFileSync(file, payload); } finally {
      try { rmSync(temp, { force: true }); } catch { /* ignore */ }
    }
  }
}

export function clientTrustPath(clientId) {
  const key = createHash('sha256').update(String(clientId)).digest('hex');
  return join(agentlimbHome(), `trust-${key}.json`);
}

export function persistedTrust(clientId) {
  const own = readJson(clientTrustPath(clientId), null);
  if (own) return own.id === clientId && own.revoked !== true;
  return Object.prototype.hasOwnProperty.call(readJson(join(agentlimbHome(), 'paired-clients.json'), {}), clientId);
}

/** Stable per-client identity. Legacy shared IDs must not grant a new client trust. */
export function clientIdentityPath(clientName, clientKind = 'generic') {
  const key = createHash('sha256').update(JSON.stringify([clientName, clientKind])).digest('hex');
  return join(agentlimbHome(), `client-${key}.json`);
}

export function loadOrCreateClientId(clientName = 'AI Agent', clientKind = 'generic') {
  const file = clientIdentityPath(clientName, clientKind);
  const existing = readJson(file, null);
  if (existing?.id) return existing.id;
  const id = randomUUID();
  writeJson(file, { id, name: clientName, kind: clientKind, createdAt: new Date().toISOString() });
  return id;
}

export function createBridge({
  clientId,
  clientName = 'AI Agent',
  clientKind = 'generic',
  ports,
  onLog,
  onUserMessage,
  onAuthorized,
  disconnectGraceMs = 3000,
  heartbeatIntervalMs = 10000,
  heartbeatTimeoutMs = 35000,
} = {}) {
  const pairedFile = join(agentlimbHome(), 'paired-clients.json');
  const candidates = ports?.length ? ports : resolveBridgePorts();
  /** @type {Map<string, {res:any, id:string, token:string, granted:boolean}>} */
  const sseClients = new Map();
  /** token -> connection id (extension identifies itself on every POST) */
  const tokenIndex = new Map();
  const pendingToolCalls = new Map(); // tool_use_id -> {resolve, reject, timer}
  let activeBrowserId = null;
  // Set when the browser answered HELLO with "not authorized"; cleared as soon
  // as one connection is granted. Only used to fail fast with a useful message.
  let deniedReason = null;
  let everConnected = false;
  let server = null;
  let port = null;
  let rpcToken = null;
  let rpcTokenFile = null;
  let heartbeat = null;
  // /health is polled several times per second by every browser tab's discovery
  // loop. Reading the trust files on each probe blocked the event loop for tens
  // of milliseconds and delayed the very handshake it was reporting on, so the
  // answer is cached: only this process writes this identity's trust file.
  let pairedCache = null;
  let pairedAtCache = null;
  // Set from MCP initialize.params.clientInfo.name — the agent software tells
  // us who it is, so the user never has to type a name to authorize it.
  let effectiveClientName = clientName;

  function log(level, message) {
    onLog?.(level, message);
  }

  function pairedClients() {
    return readJson(pairedFile, {});
  }

  function isPaired() {
    if (pairedCache === null) {
      pairedCache = persistedTrust(clientId);
      if (pairedCache) {
        const record = readJson(clientTrustPath(clientId), null);
        pairedAtCache = record?.pairedAt || null;
      }
    }
    return pairedCache;
  }

  /**
   * What the host knows about the connection right now. `ping` attaches this to
   * its pong so one tool call answers "am I connected?" completely — the agent
   * should never have to guess, re-read install docs, or re-run setup for this.
   */
  function listBrowsers() {
    return [...sseClients.values()].map((conn) => ({
      id: conn.browser?.id || conn.token,
      label: conn.browser?.label || conn.browser?.id || conn.token,
      authorized: conn.granted === true,
      active: conn.id === activeBrowserId,
    }));
  }

  function resolveBrowser(target) {
    const query = String(target || '').trim();
    if (!query) return null;
    const lower = query.toLowerCase();
    const grantedList = [...sseClients.values()].filter((c) => c.granted);
    // 1. Exact ID or token match
    const exactId = grantedList.find((c) => (c.browser?.id || '').toLowerCase() === lower || c.token.toLowerCase() === lower);
    if (exactId) return exactId;
    // 2. Exact label match
    const exactLabel = grantedList.find((c) => (c.browser?.label || '').toLowerCase() === lower);
    if (exactLabel) return exactLabel;
    // 3. Substring match on label or id (e.g. "work" matches "work@example.com")
    const subMatches = grantedList.filter(
      (c) => (c.browser?.label || '').toLowerCase().includes(lower) || (c.browser?.id || '').toLowerCase().includes(lower),
    );
    if (subMatches.length === 1) return subMatches[0];
    if (subMatches.length > 1) {
      const names = subMatches.map((c) => `"${c.browser?.label || c.browser?.id}" (${c.browser?.id || c.token})`).join(', ');
      throw new Error(`Ambiguous browser target "${query}" matched multiple profiles: ${names}. Pass the exact id or label.`);
    }
    const available = grantedList.map((c) => `"${c.browser?.label || c.browser?.id}" (id: ${c.browser?.id || c.token})`).join(', ') || 'none';
    throw new Error(`Target browser "${query}" not found. Connected authorized browsers: ${available}.`);
  }

  function connectionStatus() {
    const connection = activeConnection();
    const authorized = connection?.granted === true;
    const browsers = listBrowsers();
    const grantedBrowsers = browsers.filter((b) => b.authorized);
    const hostVersion = `${APP_VERSION}-${APP_BUILD}`;
    const reportedExtensionVersion = connection?.extensionVersion || null;
    const extensionVersion = reportedExtensionVersion || hostVersion;
    const versionMismatch = Boolean(reportedExtensionVersion && reportedExtensionVersion !== hostVersion);
    let note;
    if (authorized) {
      const baseNote = grantedBrowsers.length > 1
        ? `Multiple Chrome profiles are connected (${grantedBrowsers.map((b) => `${b.label} [${b.id}]`).join(', ')}). Pass the "browser" argument on tool calls to target a specific profile, or ask the user which browser to operate if their request is ambiguous.`
        : 'You are connected and authorized. Trust persists across restarts, so nothing needs to be re-paired, restarted or approved. Tell the user "Connected" and start the task.';
      const parseVerParts = (v) => String(v || '').split(/[^0-9]+/).filter(Boolean).map(Number);
      const cmpVer = (a, b) => {
        const pa = parseVerParts(a);
        const pb = parseVerParts(b);
        const len = Math.max(pa.length, pb.length);
        for (let i = 0; i < len; i++) {
          const diff = (pa[i] || 0) - (pb[i] || 0);
          if (diff !== 0) return diff;
        }
        return 0;
      };
      const mismatchRemediation = versionMismatch && cmpVer(reportedExtensionVersion, hostVersion) < 0
        ? `Open chrome://extensions and click Reload on AgentLimb (or update the extension) so the browser runs ${hostVersion}.`
        : 'Re-run `node bin/agentlimb.mjs install` from the extension folder and reload/restart your MCP server so new tools match.';
      note = versionMismatch
        ? `${baseNote} Version mismatch detected: Chrome extension is ${reportedExtensionVersion} while local MCP host is ${hostVersion}. ${mismatchRemediation}`
        : baseNote;
    } else if (connection) {
      note = 'A browser is connected but has not authorized this AI yet. Ask the user to click the copy-prompt button in the AgentLimb side panel, then retry. Do not change the MCP config or restart.';
    } else {
      note = 'No browser is connected. Keep Chrome running with the AgentLimb extension enabled and open its side panel once, then retry.';
    }
    return {
      connected: connection != null,
      authorized,
      browser: connection ? 'Chrome (AgentLimb extension)' : null,
      activeBrowserProfile: connection?.browser || null,
      ...(browsers.length > 1 ? { browsers } : {}),
      hostVersion,
      extensionVersion,
      versionMismatch,
      client: effectiveClientName,
      paired: isPaired(),
      pairedAt: pairedAtCache,
      bridgePort: port,
      note,
    };
  }

  function markPaired(name) {
    // Each process writes its own authoritative trust record. Concurrent MCP
    // clients cannot erase each other's trust through a shared JSON overwrite.
    const entry = {
      id: clientId,
      name: name || effectiveClientName,
      kind: clientKind,
      pairedAt: new Date().toISOString(),
    };
    pairedAtCache = entry.pairedAt;
    writeJson(clientTrustPath(clientId), entry);
    writeJson(pairedFile, { ...pairedClients(), [clientId]: entry });
    pairedCache = true;
  }

  function revokePairing() {
    writeJson(clientTrustPath(clientId), { id: clientId, revoked: true });
    const clients = pairedClients();
    delete clients[clientId];
    writeJson(pairedFile, clients);
    pairedCache = false;
  }

  // ── SSE ─────────────────────────────────────────────────────────────────────
  function sendTo(connection, frame) {
    try {
      connection.res.write(`data: ${JSON.stringify(frame)}\n\n`);
      return true;
    } catch (_) {
      return false;
    }
  }

  function broadcast(frame, { grantedOnly = false } = {}) {
    for (const conn of sseClients.values()) {
      if (grantedOnly && conn.granted !== true) continue;
      sendTo(conn, frame);
    }
  }

  function activeConnection() {
    return activeBrowserId ? sseClients.get(activeBrowserId) : null;
  }

  function cleanupConnection(conn) {
    if (!conn || !sseClients.has(conn.id)) return;
    sseClients.delete(conn.id);
    if (tokenIndex.get(conn.token) === conn.id) tokenIndex.delete(conn.token);
    // No browser left: the last denial no longer describes anything.
    if (sseClients.size === 0) deniedReason = null;
    const graceMs = Math.max(0, Number(disconnectGraceMs) || 0);
    for (const [useId, pending] of pendingToolCalls) {
      if (pending.connId !== conn.id || pending.disconnectTimer) continue;
      const failDisconnected = () => {
        if (!pendingToolCalls.has(useId)) return;
        clearTimeout(pending.timer);
        pendingToolCalls.delete(useId);
        pending.reject(new Error('browser disconnected during tool call — Chrome extension briefly went offline; retry once the extension reconnects'));
      };
      if (graceMs > 0) {
        // MV3 service workers may briefly recycle their SSE stream while an
        // in-flight tool is still finishing its HTTP POST /api/message reply.
        pending.disconnectTimer = setTimeout(failDisconnected, graceMs);
      } else {
        failDisconnected();
      }
    }
    if (activeBrowserId === conn.id) {
      activeBrowserId = null;
      // Another already-authorized browser keeps working without a re-grant.
      const survivor = [...sseClients.values()].find((other) => other.granted);
      if (survivor) activeBrowserId = survivor.id;
      log('warn', 'active browser disconnected');
    }
  }

  // ── HTTP ───────────────────────────────────────────────────────────────────
  async function handleRequest(req, res) {
    const baseHeaders = { 'X-Content-Type-Options': 'nosniff' };
    if (!isAllowedHost(req.headers.host, port)) {
      res.writeHead(403, { ...baseHeaders, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden host' }));
      return;
    }

    const origin = req.headers.origin;
    const extOrigin = isExtensionOrigin(origin);
    const cors = extOrigin
      ? {
          ...baseHeaders,
          'Access-Control-Allow-Origin': origin.trim(),
          Vary: 'Origin',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        }
      : { ...baseHeaders };

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host}`);
    } catch (_) {
      res.writeHead(400, { ...baseHeaders, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'invalid url' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      if (!extOrigin || url.pathname === '/api/tool') {
        res.writeHead(403, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'forbidden origin' }));
        return;
      }
      res.writeHead(204, cors);
      res.end();
      return;
    }

    // Reject requests bearing any non-extension Origin (web pages, sandboxed iframes, null, etc.).
    if (origin !== undefined && !extOrigin) {
      res.writeHead(403, { ...baseHeaders, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'forbidden origin' }));
      return;
    }

    const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string'
      ? req.headers['sec-fetch-site'].trim().toLowerCase()
      : '';

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: true,
        service: 'agentlimb-bridge',
        version: APP_VERSION,
        port,
        browsers: sseClients.size,
        browserList: listBrowsers(),
        paired: isPaired(),
        authorized: activeConnection() != null,
        activeBrowser: activeConnection() != null,
        denied: deniedReason,
        stage: activeConnection() ? 'ready' : sseClients.size ? 'awaiting_authorization' : 'awaiting_extension',
        client: { id: clientId, name: effectiveClientName, kind: clientKind },
      }));
      return;
    }

    // HTTP Tool RPC: local scripts only — strictly blocks all browser origins and requires Bearer token.
    if (req.method === 'POST' && url.pathname === '/api/tool') {
      if (origin !== undefined || secFetchSite) {
        res.writeHead(403, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'browser origins are forbidden on /api/tool' }));
        return;
      }
      if (!isJsonContentType(req.headers['content-type'])) {
        res.writeHead(415, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Content-Type must be application/json' }));
        return;
      }
      const auth = req.headers.authorization || '';
      const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
      if (!match || !tokensEqual(match[1], rpcToken)) {
        res.writeHead(401, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'unauthorized: valid Bearer token required' }));
        return;
      }
      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        res.writeHead(err.statusCode || 400, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
        return;
      }
      let requestedTool = '';
      try {
        const body = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {};
        const { tool, arguments: toolArgs, timeoutMs } = body;
        requestedTool = String(tool || '');
        if (tool === 'say') {
          const ok = sayToUser(toolArgs?.text, toolArgs?.browser);
          res.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result: { ok, text: toolArgs?.text } }));
          return;
        }
        const result = await callTool(tool, toolArgs, timeoutMs || 60000);
        res.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        const fault = classifyAgentLimbFault(err.message, requestedTool);
        res.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message, faultLayer: fault.layer, retryable: fault.retryable, hint: fault.hint }));
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, {
        ...cors,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      const id = randomUUID();
      const token = url.searchParams.get('b') || randomUUID();
      const conn = { res, id, token, granted: false, browser: null, extensionVersion: null, lastSeenAt: Date.now() };
      sseClients.set(id, conn);
      tokenIndex.set(token, id);
      everConnected = true;
      log('info', `browser connected (${sseClients.size} total)`);

      // The extension answers GRANT after HELLO — no browser page is involved.
      sendTo(conn, {
        t: WIRE.HELLO,
        hostVersion: `${APP_VERSION}-${APP_BUILD}`,
        client: { id: clientId, name: effectiveClientName, kind: clientKind },
      });

      req.on('close', () => {
        cleanupConnection(conn);
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/message') {
      if (!extOrigin && (secFetchSite === 'cross-site' || secFetchSite === 'same-site')) {
        res.writeHead(403, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'forbidden origin' }));
        return;
      }
      if (!isJsonContentType(req.headers['content-type'])) {
        res.writeHead(415, { ...baseHeaders, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Content-Type must be application/json' }));
        return;
      }
      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        res.writeHead(err.statusCode || 400, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
        return;
      }
      let frame;
      try {
        frame = JSON.parse(rawBody.toString('utf8'));
      } catch (_) {
        res.writeHead(400, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'invalid JSON' }));
        return;
      }
      try {
        await handleFrame(frame);
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (error) {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: error.message }));
      }
      return;
    }

    res.writeHead(404, { ...cors, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  }

  // ── handshake ──────────────────────────────────────────────────────────────
  /** The extension decides; the host only records the answer. */
  function handleGrant(frame, browserConn) {
    if (!browserConn) return;
    if (typeof frame.extensionVersion === 'string' && frame.extensionVersion.trim()) {
      browserConn.extensionVersion = frame.extensionVersion.trim();
    }
    if (frame.browser && typeof frame.browser === 'object') {
      browserConn.browser = {
        id: String(frame.browser.id || browserConn.token).trim(),
        label: String(frame.browser.label || frame.browser.id || browserConn.token).trim(),
      };
    }
    if (frame.ok) {
      markPaired(frame.name || effectiveClientName);
      browserConn.granted = true;
      deniedReason = null;
      if (!activeBrowserId) activeBrowserId = browserConn.id;
      const name = frame.name || effectiveClientName;
      const bLabel = browserConn.browser?.label ? ` (${browserConn.browser.label})` : '';
      log('info', `browser authorized this client as "${name}"${bLabel}`);
      // The agent has no other way to learn this. The extension knows it is
      // paired; the side panel shows it; but the agent only finds out if it
      // happens to call a tool — which is why it kept re-running setup after a
      // restart even though trust had been restored automatically.
      //
      // Reported off to the side and never allowed to throw: the grant itself
      // is already recorded, and a status-reporting bug must not be able to
      // fail the authorization.
      try {
        const status = connectionStatus();
        setImmediate(() => { try { onAuthorized?.({ client: name, at: new Date().toISOString(), status }); } catch (_) { /* ignore */ } });
      } catch (_) { /* ignore */ }
      return;
    }
    deniedReason = frame.reason || 'not_authorized';
    log('warning',
      '浏览器还没有授权这个 AI 接入。请让用户在 AgentLimb 侧栏点「复制连接提示词」（打开 30 分钟接入窗口）后重试，不需要改配置或重启。');
  }

  // ── frames from the extension ───────────────────────────────────────────────
  async function handleFrame(frame) {
    const browserConn = frame.b ? sseClients.get(tokenIndex.get(frame.b) || '') : null;
    if (browserConn) browserConn.lastSeenAt = Date.now();

    switch (frame.t) {
      case WIRE.GRANT: {
        handleGrant(frame, browserConn);
        break;
      }

      case WIRE.TOOL_RESULT: {
        const pending = pendingToolCalls.get(frame.tool_use_id);
        if (!pending) break;
        clearTimeout(pending.timer);
        if (pending.disconnectTimer) clearTimeout(pending.disconnectTimer);
        pendingToolCalls.delete(frame.tool_use_id);
        if (frame.ok) pending.resolve({ result: frame.result, userMessages: frame.userMessages || [], browser: browserConn?.browser || pending.browser || null });
        else pending.reject(new Error(frame.error || 'tool failed'));
        break;
      }

      case WIRE.PONG:
        break;

      case WIRE.USER_MESSAGE: {
        const bInfo = browserConn?.browser || null;
        log('info', `user message: ${frame.text}${frame.page ? ` (page: ${frame.page.url})` : ''}${bInfo ? ` [browser: ${bInfo.label}]` : ''}`);
        onUserMessage?.(frame.text, frame.page, bInfo);
        // Relay only to authorized browsers so ungranted SSE listeners cannot eavesdrop on page context/screenshots.
        broadcast({
          t: WIRE.USER_MESSAGE,
          text: frame.text,
          at: frame.at || new Date().toISOString(),
          page: frame.page,
          ...(bInfo ? { browser: bInfo } : {}),
        }, { grantedOnly: true });
        break;
      }

      case WIRE.REVOKED: {
        if (frame.client_id && frame.client_id !== clientId) break;
        revokePairing();
        // The channel stays open but is no longer usable: the next tool call must
        // fail with the actionable "not authorized" message instead of reaching
        // a browser that just removed this AI.
        if (browserConn) browserConn.granted = false;
        if (browserConn && activeBrowserId === browserConn.id) activeBrowserId = null;
        deniedReason = 'revoked';
        log('warning', '用户已在浏览器侧移除这个 AI（侧栏点了「移除」）——你不再能控制这个浏览器。需要时请让用户重新点「复制连接提示词」。');
        break;
      }

      default:
        break;
    }
  }

  /** Wait for the extension to answer HELLO with a grant. */
  async function waitForGrant(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (activeConnection()) return true;
      if (deniedReason) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return activeConnection() != null;
  }

  const NOT_AUTHORIZED = 'This AI is not authorized by the browser yet. Ask the user to click the copy-prompt button in the AgentLimb side panel — that authorizes the next AI for 30 minutes. No MCP config change or restart is needed; just retry after the user clicks.';

  // ── tool calls ──────────────────────────────────────────────────────────────
  async function callTool(tool, args = {}, timeoutMs = 65000) {
    if (!activeConnection()) {
      // No authorized browser. Three different situations:
      //  (a) the extension never connected — fail fast, nothing will happen
      //  (b) it connected and said "not authorized" — one Copy click fixes it
      //  (c) it connected and the grant is still in flight — wait a beat
      if (deniedReason) throw new Error(NOT_AUTHORIZED);
      if (!everConnected) {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline && !everConnected) {
          await new Promise((r) => setTimeout(r, 500));
        }
        if (!everConnected) {
          throw new Error(
            'no browser extension connected. Install/enable the AgentLimb extension and keep Chrome running.',
          );
        }
      }
      // A browser was here and dropped: most likely the MV3 worker was
      // suspended, and it cannot answer until Chrome revives it (30 s alarm
      // floor). Wait for that revival instead of reporting a failure the user
      // has no way to act on.
      await waitForGrant(35000);
      if (deniedReason) throw new Error(NOT_AUTHORIZED);
      if (!activeConnection()) {
        throw new Error(
          'the browser has not taken control yet — open the AgentLimb side panel in Chrome (its discovery loop wakes the extension), then retry',
        );
      }
    }
    const { browser: targetBrowser, ...rawCleanArgs } = args || {};
    let cleanArgs = rawCleanArgs;
    if (tool === 'upload_file') {
      cleanArgs = { ...rawCleanArgs, files: normalizeUploadFiles(rawCleanArgs.files) };
    } else if (tool === 'browser_batch' && Array.isArray(rawCleanArgs.actions)) {
      cleanArgs = {
        ...rawCleanArgs,
        actions: rawCleanArgs.actions.map((entry) => {
          if (entry && entry.tool === 'upload_file') {
            const entryArgs = entry.args || {};
            return { ...entry, args: { ...entryArgs, files: normalizeUploadFiles(entryArgs.files) } };
          }
          return entry;
        }),
      };
    }
    let targetConn = activeConnection();
    if (targetBrowser) {
      targetConn = resolveBrowser(targetBrowser);
      activeBrowserId = targetConn.id;
    }
    const toolUseId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = pendingToolCalls.get(toolUseId);
        if (pending?.disconnectTimer) clearTimeout(pending.disconnectTimer);
        pendingToolCalls.delete(toolUseId);
        reject(new Error(`tool ${tool} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pendingToolCalls.set(toolUseId, {
        resolve,
        reject,
        timer,
        disconnectTimer: null,
        connId: targetConn.id,
        browser: targetConn.browser || null,
      });
      const sent = sendTo(targetConn, { t: WIRE.TOOL_CALL, tool_use_id: toolUseId, tool, args: cleanArgs, client_id: clientId, deadline: Date.now() + timeoutMs });
      if (!sent) {
        clearTimeout(timer);
        pendingToolCalls.delete(toolUseId);
        reject(new Error('failed to send tool call to browser'));
      }
    });
  }

  // ── lifecycle ───────────────────────────────────────────────────────────────
  async function start() {
    server = createServer((req, res) => {
      // The handshake is three tiny frames on two connections. With Nagle on,
      // the delayed-ACK timer adds a flat ~40 ms to every pairing; turning it
      // off makes HELLO → GRANT effectively free.
      try { req.socket.setNoDelay(true); } catch (_) { /* ignore */ }
      handleRequest(req, res).catch((error) => {
        res.writeHead(500, { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify({ ok: false, error: error.message }));
      });
    });

    for (const candidate of candidates) {
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(candidate, BRIDGE_HOST, () => {
            server.off('error', reject);
            resolve();
          });
        });
        port = candidate;
        break;
      } catch (_) {
        // port taken — try the next one
      }
    }
    if (port == null) throw new Error(`no free port in ${candidates.join(', ')}`);

    rpcToken = randomBytes(32).toString('hex');
    rpcTokenFile = bridgeTokenPath(port);
    writeSecretFile(rpcTokenFile, `${rpcToken}\n`);

    // Heartbeat: keeps a live extension worker from idling out (well under the
    // 30 s limit) and detects dead browsers. The extension answers each PING
    // with a POST, and that outbound request is itself an event the MV3 worker
    // registers — this is what keeps the connection alive with the panel closed.
    heartbeat = setInterval(() => {
      const now = Date.now();
      for (const conn of [...sseClients.values()]) {
        if (heartbeatTimeoutMs > 0 && now - conn.lastSeenAt > heartbeatTimeoutMs) {
          log('warn', `browser heartbeat timed out (${Math.round((now - conn.lastSeenAt) / 1000)}s silent); closing stale connection`);
          try { conn.res.end(); } catch (_) { /* ignore */ }
          cleanupConnection(conn);
          continue;
        }
        if (!sendTo(conn, { t: WIRE.PING })) cleanupConnection(conn);
      }
    }, heartbeatIntervalMs);

    log('info', `bridge listening on http://${BRIDGE_HOST}:${port} (paired: ${isPaired()})`);
    return port;
  }

  function stop() {
    if (heartbeat) clearInterval(heartbeat);
    for (const pending of pendingToolCalls.values()) {
      clearTimeout(pending.timer);
      if (pending.disconnectTimer) clearTimeout(pending.disconnectTimer);
    }
    pendingToolCalls.clear();
    for (const conn of sseClients.values()) {
      try { conn.res.end(); } catch (_) { /* ignore */ }
    }
    sseClients.clear();
    tokenIndex.clear();
    if (rpcTokenFile && rpcToken) {
      try {
        if (readFileSync(rpcTokenFile, 'utf8').trim() === rpcToken) {
          rmSync(rpcTokenFile, { force: true });
        }
      } catch (_) { /* ignore */ }
    }
    rpcToken = null;
    rpcTokenFile = null;
    if (server) server.close();
  }

  /**
   * Agent → panel chat. Called by the `say` tool: the reply shows up in the
   * side panel as a normal assistant message, so the panel really is a chat
   * window on the agent, not a one-way command box.
   */
  function sayToUser(text, targetBrowser) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    const at = new Date().toISOString();
    if (targetBrowser) {
      const targetConn = resolveBrowser(targetBrowser);
      if (targetConn) {
        activeBrowserId = targetConn.id;
        sendTo(targetConn, { t: WIRE.AGENT_MESSAGE, text: clean, at });
        log('info', `agent → panel (${targetConn.browser?.label || targetConn.id}): ${clean.slice(0, 120)}`);
        return true;
      }
    }
    broadcast({ t: WIRE.AGENT_MESSAGE, text: clean, at }, { grantedOnly: true });
    log('info', `agent → panel: ${clean.slice(0, 120)}`);
    return true;
  }

  return {
    start,
    setClientName(name) {
      const next = String(name || '').trim();
      if (!next || next === effectiveClientName) return false;
      effectiveClientName = next;
      log('info', `client identified itself as "${next}"`);
      return true;
    },
    stop,
    callTool,
    sayToUser,
    isPaired,
    getPort: () => port,
    getRpcToken: () => rpcToken,
    getActiveBrowser: () => activeBrowserId != null,
    listBrowsers,
    connectionStatus,
    getDeniedReason: () => deniedReason,
    revokePairing,
  };
}
