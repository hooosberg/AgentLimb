/**
 * 4-layer structured fault classifier for AgentLimb tool errors.
 *
 * Separates caller mistakes, browser/extension permissions, bridge/runtime
 * transport issues, and target-page failures so AI agents and upstream
 * harnesses (e.g. Tedcub, Claude Code, Cursor, Codex) can diagnose root
 * cause without blind retry loops.
 */

export const FAULT_LAYERS = Object.freeze({
  AGENT_PROTOCOL: 'agent_protocol',
  BROWSER_PERMISSION: 'browser_permission',
  BRIDGE_RUNTIME: 'bridge_runtime',
  TARGET_PAGE: 'target_page',
});

const STRUCTURED_PREFIX_RE = /^\[(agent_protocol|browser_permission|bridge_runtime|target_page)\]\s/;

const BROWSER_PERMISSION_RE = new RegExp(
  [
    'host permission withheld',
    'file:// access withheld',
    'site access',
    'on click',
    'not an http\\(s\\)(?:/file)? page',
    'chrome web store',
    'extensions gallery cannot be scripted',
    'cannot be scripted',
    'allow access to file urls',
    'not authorized',
    'authorization',
    'chrome://',
    'edge://',
    'about:blank',
    'permission denied',
  ].join('|'),
  'i',
);

const AGENT_PROTOCOL_RE = new RegExp(
  [
    'unknown tool',
    'unknown ref',
    'unknown ax message',
    'target browser .+ not found',
    'selector not found',
    'target element not found',
    'scope not found',
    'option not found',
    'provide ref, selector(?:, text/role)?, or x/y',
    'requires (?:text|key|actions|a non-empty|an absolute|ref|token)',
    'supports at most \\d+ actions',
    'invalid json-rpc',
    'tab \\d+ not found',
    'no active tab available',
    'is not an <input type="file">',
    'does not accept multiple files',
    'file input .+ not found',
    'file does not exist',
    'not a regular file',
    'cannot resolve (?:ref|file input)',
  ].join('|'),
  'i',
);

const BRIDGE_RUNTIME_RE = new RegExp(
  [
    'no browser connected',
    'browser busy',
    'queued action expired',
    'disconnected',
    'connection closed',
    'bridge',
    'receiving end does not exist',
    'could not establish connection',
    'message port closed',
    'back/forward cache',
    'cannot find context',
    'execution context was destroyed',
    'pagemessage\\(.+\\) timed out',
    'content script (?:did not respond|unreachable|blocked)',
    'isolated world',
    'debugger',
    'devtools',
    'econnrefused',
    'econnreset',
    'epipe',
    'initialize mcp before calling tools',
  ].join('|'),
  'i',
);

const LAYER_META = Object.freeze({
  [FAULT_LAYERS.AGENT_PROTOCOL]: {
    retryable: true,
    hint: 'Fix tool parameters or refresh element refs with read_page/find before retrying.',
  },
  [FAULT_LAYERS.BROWSER_PERMISSION]: {
    retryable: false,
    hint: 'Browser or page policy blocks scripting; fix extension Site access/file URL settings or switch to an injectable http(s) tab instead of blindly retrying.',
  },
  [FAULT_LAYERS.BRIDGE_RUNTIME]: {
    retryable: true,
    hint: 'Check Chrome/AgentLimb bridge state with ping or tabs_context before retrying.',
  },
  [FAULT_LAYERS.TARGET_PAGE]: {
    retryable: true,
    hint: 'Target page changed, timed out, or blocked the action; inspect current state with read_page or ask the user if gated.',
  },
});

/**
 * Classify an AgentLimb error string into one of 4 deterministic fault layers.
 * @param {unknown} errorLike
 * @param {string} [toolName]
 * @returns {{ layer: string, retryable: boolean, hint: string }}
 */
export function classifyAgentLimbFault(errorLike, toolName = '') {
  const raw = String(errorLike instanceof Error ? errorLike.message : errorLike || '').trim();
  const explicit = raw.match(STRUCTURED_PREFIX_RE);
  if (explicit) {
    const layer = explicit[1];
    const meta = LAYER_META[layer] || LAYER_META[FAULT_LAYERS.TARGET_PAGE];
    return { layer, retryable: meta.retryable, hint: meta.hint };
  }

  // Permission / restricted scheme checks come before bridge_runtime because
  // "content script blocked ... Site access ... On click" is a browser permission root cause.
  if (BROWSER_PERMISSION_RE.test(raw)) {
    return { layer: FAULT_LAYERS.BROWSER_PERMISSION, ...LAYER_META[FAULT_LAYERS.BROWSER_PERMISSION] };
  }
  if (AGENT_PROTOCOL_RE.test(raw)) {
    return { layer: FAULT_LAYERS.AGENT_PROTOCOL, ...LAYER_META[FAULT_LAYERS.AGENT_PROTOCOL] };
  }
  if (BRIDGE_RUNTIME_RE.test(raw)) {
    return { layer: FAULT_LAYERS.BRIDGE_RUNTIME, ...LAYER_META[FAULT_LAYERS.BRIDGE_RUNTIME] };
  }
  if (toolName === 'javascript_eval' && /timed out/i.test(raw)) {
    return { layer: FAULT_LAYERS.TARGET_PAGE, ...LAYER_META[FAULT_LAYERS.TARGET_PAGE] };
  }
  return { layer: FAULT_LAYERS.TARGET_PAGE, ...LAYER_META[FAULT_LAYERS.TARGET_PAGE] };
}

/**
 * Prefix an MCP error text with its 4-layer tag and concise next-step hint.
 * Preserves the exact original message inside the string for backward compatibility.
 * @param {unknown} errorLike
 * @param {string} [toolName]
 * @returns {string}
 */
export function formatStructuredError(errorLike, toolName = '') {
  const raw = String(errorLike instanceof Error ? errorLike.message : errorLike || 'unknown error').trim() || 'unknown error';
  if (STRUCTURED_PREFIX_RE.test(raw)) return raw;
  const { layer, hint } = classifyAgentLimbFault(raw, toolName);
  return `[${layer}] ${raw} | hint: ${hint}`;
}
