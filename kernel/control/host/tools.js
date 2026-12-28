/**
 * AgentLimb tool catalog — the single source of truth shared by:
 *   - the extension service worker (executor)
 *   - host/mcp-server.mjs (tools/list advertisement to the AI agent)
 *
 * Keep this list LEAN (17 tools). Every tool costs context tokens on every agent turn.
 */

export const HOST_TOOLS = [
  {
    name: 'tabs_context',
    description:
      'List browser tabs (id, title, url, active, windowId, muted). Without arguments lists all tabs; pass tabId for one. Call this first to learn which tab to operate.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Optional tab id to inspect.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tab_new',
    description:
      'Open a new tab in the orange AgentLimb group (background by default — no focus stealing). Returns the tab id. Finish every browser task with say to release the side-panel input.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to open. Defaults to about:blank.' },
        active: { type: 'boolean', description: 'Bring the new tab to front. Default: false.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'tab_close',
    description: 'Close a tab by id.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id to close.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  },
  {
    name: 'tab_activate',
    description: 'Focus the window and activate a tab (use only when the user should see it).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id to activate.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_page',
    description:
      'Get the page accessibility tree with element refs (pierces open & closed Shadow DOM; active modal dialogs are prioritized first). Pass mode:"diff" for fast incremental changes since last read, or scope:"dialog"/selector to read only a subtree.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab. Defaults to the active tab.' },
        filter: { type: 'string', enum: ['interactive', 'all'], description: 'Default: interactive.' },
        mode: { type: 'string', enum: ['full', 'diff'], description: 'Use "diff" after initial read to get only added/changed refs. Default: full.' },
        scope: { type: 'string', description: 'Optional subtree scope: "dialog", CSS selector, or ref.' },
        depth: { type: 'number', description: 'Max tree depth. Default: 15.' },
        limit: { type: 'number', description: 'Max elements returned. Default: 100.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'find',
    description:
      'Find elements by visible text, role, or CSS selector (pierces open & closed Shadow DOM) and return their refs — much cheaper than read_page.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab.' },
        query: { type: 'string', description: 'Visible text to match (case-insensitive).' },
        role: { type: 'string', description: 'Optional ARIA role filter, e.g. "button", "option", "textbox".' },
        selector: { type: 'string', description: 'CSS selector (alternative to query).' },
        scope: { type: 'string', description: 'Optional container scope ("dialog", selector, or ref).' },
        limit: { type: 'number', description: 'Max matches. Default: 20.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'computer',
    description:
      'Mouse/keyboard/screenshot/dialog actions via CDP. Target elements by ref, CSS selector, visible text (+ optional role), or 1:1 CSS viewport coordinates. Actions: click, double_click, right_click, hover, type, scroll, key, drag, screenshot, dialog.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'click',
            'double_click',
            'triple_click',
            'right_click',
            'hover',
            'type',
            'scroll',
            'key',
            'drag',
            'screenshot',
            'dialog',
          ],
        },
        tabId: { type: 'number', description: 'Target tab.' },
        ref: { type: 'number', description: 'Element ref from read_page/find or delta.dialogInteractive.' },
        selector: { type: 'string', description: 'CSS selector target (also targets inner scroll containers on scroll).' },
        text: { type: 'string', description: 'Text for "type" action, OR visible label/text to target dynamically on click/hover/scroll/drag (ideal inside browser_batch).' },
        value: { type: 'string', description: 'Optional text payload for "type" when using text/role to locate the field.' },
        role: { type: 'string', description: 'Optional role filter when targeting by text, e.g. "button", "option".' },
        scope: { type: 'string', description: 'Optional container scope ("dialog", selector, or ref).' },
        x: { type: 'number', description: 'Viewport x (1:1 CSS px, matching default screenshot).' },
        y: { type: 'number', description: 'Viewport y (1:1 CSS px, matching default screenshot).' },
        key: { type: 'string', description: 'Key for "key" action, e.g. "Enter", "Tab", "a".' },
        modifiers: { type: 'string', description: 'e.g. "ctrl", "shift", "ctrl+shift", "meta".' },
        deltaY: { type: 'number', description: 'Scroll delta in CSS px (negative = up).' },
        x2: { type: 'number', description: 'Drag target x.' },
        y2: { type: 'number', description: 'Drag target y.' },
        ref2: { type: 'number', description: 'Drag target element ref.' },
        selector2: { type: 'string', description: 'Drag target CSS selector.' },
        text2: { type: 'string', description: 'Drag target visible text.' },
        role2: { type: 'string', description: 'Drag target role.' },
        accept: { type: 'boolean', description: 'For "dialog" action: accept (default true) or dismiss (false) active JS alert/confirm/prompt.' },
        promptText: { type: 'string', description: 'Optional text for JS prompt() dialog.' },
        format: { type: 'string', enum: ['jpeg', 'png'], description: 'Screenshot format. Default: jpeg.' },
        fullPage: { type: 'boolean', description: 'Screenshot beyond viewport. Default: false (1:1 CSS viewport).' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'form_input',
    description:
      'Set a form value directly (text inputs, textarea, select, checkbox, radio, and modern ProseMirror/Lexical/Slate contenteditable editors). Target by ref, selector, or label text.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab.' },
        ref: { type: 'number', description: 'Element ref.' },
        selector: { type: 'string', description: 'CSS selector fallback.' },
        text: { type: 'string', description: 'Visible label/placeholder text fallback (ideal inside browser_batch).' },
        role: { type: 'string', description: 'Optional role filter, e.g. "textbox", "checkbox", "combobox".' },
        scope: { type: 'string', description: 'Optional container scope ("dialog", selector, or ref).' },
        value: { description: 'String for text/select/contenteditable, boolean for checkbox/radio.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['value'],
      additionalProperties: false,
    },
  },
  {
    name: 'upload_file',
    description:
      'Upload one or more local files to an <input type="file"> element via CDP (DOM.setFileInputFiles) without opening the OS file picker or stealing focus. Target by ref (from read_page/find) or CSS selector (defaults to input[type="file"]).',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Absolute local file paths to upload (in order).',
        },
        tabId: { type: 'number', description: 'Target tab. Defaults to the active/sticky tab.' },
        ref: { type: 'number', description: 'Element ref from read_page/find.' },
        selector: { type: 'string', description: 'CSS selector for the <input type="file"> element. Defaults to "input[type=\\"file\\"]".' },
        timeout: { type: 'number', description: 'Max ms to wait for a dynamically mounted <input type="file"> when using selector. Default: 1500, max: 10000.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['files'],
      additionalProperties: false,
    },
  },
  {
    name: 'navigate',
    description:
      'Navigate the target tab: open a URL, or go "back"/"forward" in history.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute URL, or "back"/"forward".' },
        tabId: { type: 'number', description: 'Target tab. Defaults to the active tab.' },
        waitForLoad: { type: 'boolean', description: 'Wait for load event. Default: true.' },
        timeout: { type: 'number', description: 'Load wait timeout ms. Default: 15000.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'javascript_eval',
    description:
      'Evaluate a short, non-blocking JavaScript expression in the page context (awaitPromise supported). Avoid long polling or sleep loops — use the `wait` tool for waiting. Returns the value of the last expression.',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'Short, non-blocking JS expression to evaluate.' },
        tabId: { type: 'number', description: 'Target tab.' },
        timeout: { type: 'number', description: 'Max eval timeout ms. Default: 15000, max: 25000.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      required: ['expression'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait',
    description:
      'Wait for a condition instead of polling snapshots: element visible/hidden/exists, url_contains, page_contains, or page_load.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab.' },
        selector: { type: 'string', description: 'CSS selector to wait for.' },
        text: { type: 'string', description: 'Text for url_contains / page_contains.' },
        condition: {
          type: 'string',
          enum: ['visible', 'hidden', 'exists', 'url_contains', 'page_contains', 'page_load'],
          description: 'Default: "visible" when selector given, else "page_load".',
        },
        timeout: { type: 'number', description: 'Max wait ms. Default: 10000, max: 30000.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_console_messages',
    description: 'Read recent console messages captured from the target tab (requires the tab to have been debugger-attached at least once).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab.' },
        limit: { type: 'number', description: 'Max messages. Default: 50.' },
        level: { type: 'string', enum: ['all', 'error', 'warning', 'info', 'log'], description: 'Default: all.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_network_requests',
    description: 'Read recent network requests captured from the target tab, or pass requestId to inspect a specific response body.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Target tab.' },
        limit: { type: 'number', description: 'Max requests. Default: 50.' },
        urlFilter: { type: 'string', description: 'Substring filter on request URL.' },
        requestId: { type: 'string', description: 'Optional requestId from a prior call to read its response body.' },
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'browser_batch',
    description:
      'Execute up to 20 browser actions in ONE fast pipeline (zero intermediate settle waits; supports dynamic text/role targeting across modals, wait assertions, and trailing screenshot). Prefer this over multi-turn single calls.',
    inputSchema: {
      type: 'object',
      properties: {
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
        actions: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              tool: { type: 'string', description: 'Tool name, e.g. "computer", "form_input", "navigate", "wait", "upload_file".' },
              args: { type: 'object', description: 'Tool arguments.' },
            },
            required: ['tool'],
          },
        },
      },
      required: ['actions'],
      additionalProperties: false,
    },
  },
  {
    name: 'say',
    description:
      'Finish the current browser task or answer a side-panel message. REQUIRED once every browser task is complete (including tasks started in the AI app, and failures). This releases the side-panel input. Call after all browser actions finish; do not use for progress updates. Keep the final reply brief, in the user\'s language.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Message shown in the side panel chat.' },
        browser: { type: 'string', description: 'Optional browser profile id or label to deliver to a specific browser panel (omit to broadcast to all connected panels).' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'ping',
    description: [
      'Check whether the browser connection is live and authorized. Returns a pong plus the pairing state (and all connected browser profiles when multiple Chrome instances are open).',
      'Call this FIRST whenever you are unsure whether you are connected, or when the user asks about connection status ("are you connected", "连接", "did it work").',
      'Trust persists across restarts, so a successful ping means you are ready — never re-run installation, configuration or pairing for it.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        browser: { type: 'string', description: 'Optional exact browser profile id or label from tabs_context/ping. Omit on first call — never guess.' },
      },
      additionalProperties: false,
    },
  },
];

export function findTool(name) {
  return HOST_TOOLS.find((tool) => tool.name === name) || null;
}
