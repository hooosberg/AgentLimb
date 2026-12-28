/**
 * AgentLimb a11y-tree content script
 *
 * Injected at document_start on every frame (manifest content_scripts).
 * High-speed DOM perception & actuation engine:
 *   - zero background-tab rAF throttling stall (skips rAF when document.hidden)
 *   - open AND closed Shadow DOM piercing (chrome.dom.openOrClosedShadowRoot)
 *   - modal-first priority read_page + scope + mode:"diff" incremental snapshots
 *   - zero-turn dialogInteractive refs surfaced in post-action stateDigest
 *   - semantic just-in-time target resolution (text + role + scope) for batching
 *   - framework-compatible contenteditable input (Selection + execCommand / beforeinput)
 *   - targeted inner-container scrolling & innerScroll delta tracking
 */
(function () {
  if (window.__agentlimbAX) return;

  const MAX_NODES = 5000;
  const MAX_TEXT = 80;
  const MAX_DEPTH = 15;
  const INTERACTIVE_TAGS = new Set([
    'a', 'button', 'input', 'select', 'textarea', 'summary', 'label', 'option',
  ]);
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'checkbox', 'radio', 'textbox', 'combobox', 'listbox',
    'slider', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'option', 'searchbox', 'spinbutton', 'treeitem', 'dialog',
  ]);
  const REDACT_AUTOCOMPLETE = [
    'current-password', 'new-password', 'one-time-code',
    'cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year',
  ];
  const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], dialog[open], [role="listbox"], [role="menu"]';
  const MODAL_SELECTOR = '[role="dialog"], [role="alertdialog"], dialog[open]';

  const state = {
    refCounter: 0,
    elementMap: Object.create(null), // ref -> {el, frameOffset}
    reverseMap: new WeakMap(), // el -> ref
    lastTreeLines: new Map(), // ref -> rendered line signature (for mode: "diff")
    lastTreeScope: '',
    lastTreeUrl: '',
    lastInnerScroll: '',
  };
  window.__agentlimbAX = state;

  // ── shadow & layout helpers ────────────────────────────────────────────────
  function getShadow(el) {
    if (!el || el.nodeType !== 1) return null;
    try {
      if (typeof chrome !== 'undefined' && chrome?.dom?.openOrClosedShadowRoot) {
        const root = chrome.dom.openOrClosedShadowRoot(el);
        if (root) return root;
      }
    } catch (_) { /* non-extension test world */ }
    return el.shadowRoot || null;
  }

  async function settleLayout() {
    // scrollIntoView({ behavior: 'instant' }) updates layout synchronously upon
    // getBoundingClientRect(). In background tabs (document.hidden), Chromium
    // throttles or pauses requestAnimationFrame for 1s–8s, so never wait on rAF there.
    if (document.hidden || typeof requestAnimationFrame !== 'function') return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 16);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  // ── role & name ────────────────────────────────────────────────────────────
  function roleOf(el) {
    const explicit = el.getAttribute && el.getAttribute('role');
    if (explicit) return explicit.toLowerCase();
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'file') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'search') return 'searchbox';
      if (type === 'number') return 'spinbutton';
      return 'textbox';
    }
    return {
      a: 'link', button: 'button', select: 'combobox', option: 'option', textarea: 'textbox',
      summary: 'button', label: 'label', dialog: 'dialog',
      h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
      img: 'image', nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo',
      section: 'region', article: 'article', aside: 'complementary', form: 'form',
      table: 'table', ul: 'list', ol: 'list', li: 'listitem', iframe: 'document',
    }[tag] || 'generic';
  }

  function isSensitive(el) {
    const type = (el.getAttribute && el.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || type === 'hidden') return true;
    const ac = (el.getAttribute && el.getAttribute('autocomplete') || '').toLowerCase();
    return REDACT_AUTOCOMPLETE.some((k) => ac.includes(k));
  }

  function directText(el) {
    let out = '';
    for (const node of el.childNodes || []) {
      if (node.nodeType === 3) out += node.textContent;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function fullText(el) {
    return String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function labelFor(el) {
    if (!el.getAttribute) return '';
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    if (el.id) {
      try {
        const root = typeof el.getRootNode === 'function' ? el.getRootNode() : document;
        const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : el.id.replace(/"/g, '\\"');
        const lbl = root?.querySelector?.(`label[for="${esc}"]`);
        if (lbl) {
          const t = directText(lbl) || fullText(lbl);
          if (t) return t;
        }
      } catch (_) { /* invalid id selector */ }
    }
    const wrapping = el.closest && el.closest('label');
    if (wrapping) {
      const t = directText(wrapping) || fullText(wrapping);
      if (t) return t;
    }
    const placeholder = el.getAttribute('placeholder');
    if (placeholder && placeholder.trim()) return placeholder.trim();
    const title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();
    const alt = el.getAttribute('alt');
    if (alt && alt.trim()) return alt.trim();
    return '';
  }

  function accessibleName(el) {
    if (!el || !el.getAttribute) return '';
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const root = typeof el.getRootNode === 'function' ? el.getRootNode() : document;
      const parts = labelledby.split(/\s+/).map((id) => {
        try {
          const target = root?.getElementById ? root.getElementById(id) : document.getElementById(id);
          return target ? (directText(target) || fullText(target)) : '';
        } catch (_) { return ''; }
      });
      const joined = parts.filter(Boolean).join(' ').trim();
      if (joined) return joined.slice(0, MAX_TEXT);
    }
    const lbl = labelFor(el);
    if (lbl) return lbl.slice(0, MAX_TEXT);
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea') {
      const v = el.value || '';
      if (v) return isSensitive(el) ? '[redacted]' : `value: ${v.slice(0, MAX_TEXT)}`;
    }
    if (tag === 'select') {
      const opt = el.options && el.options[el.selectedIndex];
      if (opt) return opt.textContent.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    }
    if (tag === 'img') return '';
    const own = directText(el);
    if (own) return own.slice(0, MAX_TEXT);
    if (isInteractive(el) || /^h[1-6]$/.test(tag)) {
      const nested = fullText(el);
      if (nested) return nested.slice(0, MAX_TEXT);
    }
    return '';
  }

  // ── refs ───────────────────────────────────────────────────────────────────
  function refFor(el, frameOffset) {
    let ref = state.reverseMap.get(el);
    const off = frameOffset || { x: 0, y: 0 };
    if (ref == null) {
      ref = ++state.refCounter;
      state.reverseMap.set(el, ref);
    }
    state.elementMap[ref] = { el, frameOffset: off };
    return ref;
  }

  function normalizeRefKey(rawRef) {
    if (typeof rawRef === 'number') return Number.isFinite(rawRef) ? String(rawRef) : null;
    if (typeof rawRef !== 'string') return null;
    const trimmed = rawRef.trim();
    if (!trimmed) return null;
    const match = /^(?:ref\s*[:=]\s*|#)?(\d+)$/i.exec(trimmed);
    return match ? match[1] : trimmed;
  }

  // ── visibility & interactivity ─────────────────────────────────────────────
  function isHidden(el) {
    if (!el || el.hidden || (el.getAttribute && el.getAttribute('aria-hidden') === 'true')) return true;
    const win = el.ownerDocument?.defaultView;
    const style = win?.getComputedStyle ? win.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return true;
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'option') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      // Custom web-component hosts (e.g. display:contents or shadow button host) may have
      // zero box themselves while their shadowRoot children are visible; do not prune shadow hosts!
      if (getShadow(el)) return false;
      if (el.offsetParent === null && (!style || style.position !== 'fixed') && tag !== 'body' && tag !== 'html') return true;
      if (!INTERACTIVE_TAGS.has(tag)) return true;
    }
    return false;
  }

  function isInteractive(el) {
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (INTERACTIVE_TAGS.has(tag)) {
      if (tag === 'label' || tag === 'option') return true;
      if (tag === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'hidden') return false;
      return true;
    }
    const role = (el.getAttribute && el.getAttribute('role') || '').toLowerCase();
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (el.isContentEditable) return true;
    if (el.hasAttribute && (el.hasAttribute('onclick') || el.hasAttribute('tabindex'))) return true;
    return false;
  }

  // ── deep traversal (open + closed Shadow DOM + same-origin iframes) ────────
  function collectDeepElements(root, selector, frameOffset, out) {
    if (!root || !root.querySelectorAll) return;
    const off = frameOffset || { x: 0, y: 0 };
    if (selector) {
      try {
        for (const el of root.querySelectorAll(selector)) out.push({ el, frameOffset: off });
      } catch (_) { /* ignore invalid selector on sub-root */ }
    } else {
      for (const el of root.querySelectorAll('*')) out.push({ el, frameOffset: off });
    }
    for (const el of root.querySelectorAll('*')) {
      const shadow = getShadow(el);
      if (shadow) collectDeepElements(shadow, selector, off, out);
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            const doc = el.contentDocument;
            const rootNode = selector ? doc : (doc.body || doc.documentElement);
            if (rootNode) {
              const rect = el.getBoundingClientRect();
              collectDeepElements(rootNode, selector, {
                x: off.x + rect.left,
                y: off.y + rect.top,
              }, out);
            }
          }
        } catch (_) { /* cross-origin iframe */ }
      }
    }
  }

  function deepQueryFirst(root, selector, frameOffset = { x: 0, y: 0 }) {
    if (!root) return null;
    if (root.querySelector) {
      const direct = root.querySelector(selector);
      if (direct) return { el: direct, frameOffset };
    }
    const hits = [];
    collectDeepElements(root, selector, frameOffset, hits);
    return hits[0] || null;
  }

  function resolveScopeRoot(rawScope) {
    if (!rawScope) return { root: document.body || document.documentElement, offset: { x: 0, y: 0 } };
    const trimmed = String(rawScope).trim();
    if (trimmed === 'dialog' || trimmed === 'modal') {
      const modals = [];
      collectDeepElements(document.body || document.documentElement, MODAL_SELECTOR, { x: 0, y: 0 }, modals);
      const visible = modals.filter(({ el }) => !isHidden(el));
      if (visible.length) {
        const top = visible[visible.length - 1];
        return { root: top.el, offset: top.frameOffset };
      }
    }
    const refKey = /^(?:ref\s*[:=]\s*|#)(\d+)$/i.test(trimmed) || /^\d+$/.test(trimmed)
      ? normalizeRefKey(trimmed)
      : null;
    if (refKey && state.elementMap[refKey]?.el?.isConnected) {
      const entry = state.elementMap[refKey];
      return { root: entry.el, offset: entry.frameOffset || { x: 0, y: 0 } };
    }
    try {
      const hit = deepQueryFirst(document, trimmed);
      if (hit) return { root: hit.el, offset: hit.frameOffset };
    } catch (_) { /* invalid selector */ }
    return { root: null, offset: { x: 0, y: 0 } };
  }

  // ── tree build (modal-first priority + scope + incremental diff) ───────────
  function buildTree(options = {}) {
    const filter = options.filter === 'all' ? 'all' : 'interactive';
    const mode = options.mode === 'diff' ? 'diff' : 'full';
    const maxDepth = Math.min(Number(options.depth) || MAX_DEPTH, 30);
    const limit = Math.min(Number(options.limit) || 100, 300);
    const scopeKey = options.scope ? String(options.scope).trim() : '';
    const currentUrl = String(location.href || '');
    const prevTreeLines = (state.lastTreeScope === scopeKey && state.lastTreeUrl === currentUrl)
      ? state.lastTreeLines
      : new Map();
    const lines = [];
    const refs = [];
    const currentLines = new Map();
    const visitedRoots = new Set();
    let budget = MAX_NODES;
    let truncated = false;
    let changedCount = 0;
    let unchangedCount = 0;

    function walkContainer(container, depth, frameOffset) {
      if (!container || depth > maxDepth) return;
      const shadow = getShadow(container);
      if (shadow) {
        for (const node of Array.from(shadow.children || [])) {
          if (budget-- <= 0 || refs.length >= limit) { if (budget <= 0 || refs.length >= limit) truncated = true; return; }
          walkElement(node, depth, frameOffset);
        }
      }
      for (const node of Array.from(container.children || [])) {
        if (budget-- <= 0 || refs.length >= limit) { if (budget <= 0 || refs.length >= limit) truncated = true; return; }
        walkElement(node, depth, frameOffset);
      }
    }

    function walkElement(el, depth, frameOffset) {
      if (!el || visitedRoots.has(el)) return;
      const tag = el.tagName ? el.tagName.toLowerCase() : '';
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return;

      if (tag === 'iframe') {
        let doc = null;
        try { doc = el.contentDocument; } catch (_) { doc = null; }
        if (doc && doc.documentElement) {
          const rect = el.getBoundingClientRect();
          const childOffset = {
            x: (frameOffset ? frameOffset.x : 0) + rect.left,
            y: (frameOffset ? frameOffset.y : 0) + rect.top,
          };
          if (mode === 'full') lines.push(`${'  '.repeat(depth)}- iframe (same-origin)`);
          walkContainer(doc.documentElement, depth + 1, childOffset);
        } else if (mode === 'full') {
          lines.push(`${'  '.repeat(depth)}- iframe (cross-origin, url: ${(el.src || '').slice(0, 120)})`);
        }
        return;
      }

      if (isHidden(el)) return;
      const interactive = isInteractive(el);

      if (filter === 'interactive' && !interactive) {
        walkContainer(el, depth, frameOffset);
        return;
      }

      const ref = refFor(el, frameOffset);
      const role = roleOf(el);
      const name = accessibleName(el);
      refs.push(ref);

      const attrs = [];
      if (el.href && tag === 'a') attrs.push(`href=${shorten(el.href)}`);
      if (tag === 'input') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        attrs.push(`type=${type}`);
        if (isSensitive(el)) attrs.push('value=[redacted]');
        else if (el.value) attrs.push(`value="${escapeAttr(el.value.slice(0, 40))}"`);
        if (el.checked) attrs.push('checked');
      }
      if ((tag === 'input' || tag === 'textarea') && el.placeholder && el.placeholder.trim() && el.placeholder.trim() !== name) {
        attrs.push(`placeholder="${escapeAttr(el.placeholder.trim().slice(0, 40))}"`);
      }
      if (tag === 'select') attrs.push(`value="${escapeAttr(el.value)}"`);
      if (tag === 'option' && el.selected) attrs.push('selected');
      if (el.disabled) attrs.push('disabled');

      let sig = `ref=${ref} ${role}`;
      if (name) sig += ` "${escapeAttr(name)}"`;
      if (attrs.length) sig += ` [${attrs.join(', ')}]`;
      currentLines.set(ref, sig);

      if (mode === 'diff') {
        const prevSig = prevTreeLines.get(ref);
        if (prevSig === sig) {
          unchangedCount += 1;
        } else {
          lines.push(`${prevSig == null ? '+' : '~'} ${sig}`);
          changedCount += 1;
        }
      } else {
        lines.push(`${'  '.repeat(depth)}- ${sig}`);
      }

      if (refs.length >= limit) { truncated = true; return; }
      walkContainer(el, depth + 1, frameOffset);
    }

    try {
      const bodyRoot = document.body || document.documentElement;
      if (!bodyRoot) return { ok: false, error: 'document has no root element yet' };

      if (options.scope) {
        const scoped = resolveScopeRoot(options.scope);
        if (!scoped.root) return { ok: false, error: `scope not found: ${options.scope}` };
        walkElement(scoped.root, 0, scoped.offset);
      } else {
        // Prioritize active open modal dialogs so heavy SPAs with 100+ background
        // nav elements never truncate a newly opened modal dialog at the bottom!
        const modalHits = [];
        collectDeepElements(bodyRoot, MODAL_SELECTOR, { x: 0, y: 0 }, modalHits);
        const openModals = modalHits.filter(({ el }) => !isHidden(el));
        for (let i = openModals.length - 1; i >= 0; i--) {
          if (refs.length >= limit) { truncated = true; break; }
          const m = openModals[i];
          if (mode === 'full') lines.push(`- [active-dialog] "${escapeAttr(accessibleName(m.el) || 'dialog')}"`);
          walkElement(m.el, 1, m.frameOffset);
          visitedRoots.add(m.el);
        }
        if (refs.length < limit) {
          walkContainer(bodyRoot, 0, { x: 0, y: 0 });
        }
      }

      let removedCount = 0;
      if (mode === 'diff' && prevTreeLines.size > 0) {
        for (const oldRef of prevTreeLines.keys()) {
          if (!currentLines.has(oldRef)) removedCount += 1;
        }
        if (removedCount > 0) lines.push(`(- ${removedCount} previous elements closed/hidden)`);
      }
      state.lastTreeLines = currentLines;
      state.lastTreeScope = scopeKey;
      state.lastTreeUrl = currentUrl;

      // Zero-cost passive WebMCP (`navigator.modelContext`) contract discovery
      let webmcpTools;
      try {
        const mc = typeof navigator !== 'undefined' ? navigator?.modelContext : null;
        if (mc && Array.isArray(mc.tools) && mc.tools.length) {
          webmcpTools = mc.tools.slice(0, 15).map((t) => String(t?.name || '')).filter(Boolean);
        }
      } catch (_) { /* ignore */ }

      const emptyText = mode === 'diff'
        ? `(no interactive changes; ${unchangedCount} elements unchanged)`
        : '(no interactive elements found)';

      return {
        ok: true,
        tree: lines.join('\n') || emptyText,
        count: refs.length,
        refs,
        truncated,
        ...(mode === 'diff' ? { mode: 'diff', changedCount, unchangedCount, ...(removedCount > 0 ? { removedCount } : {}) } : {}),
        ...(webmcpTools?.length ? { webmcpTools } : {}),
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  function shorten(url) {
    try {
      const u = new URL(url, document.baseURI);
      return (u.pathname + u.search).slice(0, 60) || '/';
    } catch (_) {
      return String(url).slice(0, 60);
    }
  }

  function escapeAttr(s) {
    return String(s).replace(/"/g, "'").replace(/\n/g, ' ').slice(0, MAX_TEXT);
  }

  // ── semantic matching & find ───────────────────────────────────────────────
  function matchCandidateScore(el, queryLower, targetRoleLower, inOverlaySet) {
    if (isHidden(el)) return -1;
    const role = roleOf(el);
    if (targetRoleLower && role !== targetRoleLower) {
      // Allow tag fallback (e.g. role='button' matches tag='button' or role='menuitem'/'option' when appropriate)
      const tag = el.tagName ? el.tagName.toLowerCase() : '';
      if (tag !== targetRoleLower) return -1;
    }
    if (!queryLower) return targetRoleLower ? 10 : -1;

    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    const own = directText(el).toLowerCase();
    const acc = (isInteractive(el) || /^h[1-6]$/.test(tag) || targetRoleLower) ? accessibleName(el).toLowerCase() : '';
    const aria = (el.getAttribute && el.getAttribute('aria-label') || '').trim().toLowerCase();
    const placeholder = (el.getAttribute && el.getAttribute('placeholder') || '').trim().toLowerCase();
    const title = (el.getAttribute && el.getAttribute('title') || '').trim().toLowerCase();
    const val = el.value != null && !isSensitive(el) ? String(el.value).trim().toLowerCase() : '';

    let textScore = -1;
    if (acc === queryLower || aria === queryLower || own === queryLower || placeholder === queryLower) {
      textScore = 60;
    } else if (acc.startsWith(queryLower) || own.startsWith(queryLower) || aria.startsWith(queryLower)) {
      textScore = 35;
    } else if (
      own.includes(queryLower)
      || acc.includes(queryLower)
      || val.includes(queryLower)
      || aria.includes(queryLower)
      || placeholder.includes(queryLower)
      || title.includes(queryLower)
    ) {
      textScore = 15;
    }
    if (textScore < 0) return -1;

    let score = textScore;
    if (isInteractive(el)) score += 50;
    if (inOverlaySet && inOverlaySet.has(el)) score += 100;
    // Prefer tighter leaf elements over outer wrapper containers
    const childLen = el.children ? el.children.length : 0;
    score -= Math.min(childLen, 12);
    return score;
  }

  function collectOverlayElementSet(root) {
    const set = new Set();
    const overlays = [];
    collectDeepElements(root, OVERLAY_SELECTOR, { x: 0, y: 0 }, overlays);
    for (const { el } of overlays) {
      if (isHidden(el)) continue;
      set.add(el);
      const descendants = [];
      collectDeepElements(el, null, { x: 0, y: 0 }, descendants);
      for (const d of descendants) set.add(d.el);
    }
    return set;
  }

  function findElements(options = {}) {
    const limit = Math.min(Number(options.limit) || 20, 50);
    const matches = [];
    const scopeInfo = options.scope ? resolveScopeRoot(options.scope) : { root: document.body || document.documentElement, offset: { x: 0, y: 0 } };
    if (!scopeInfo.root) return { ok: false, error: `scope not found: ${options.scope}` };

    let candidates = [];
    if (options.selector) {
      try {
        document.querySelectorAll(options.selector);
        collectDeepElements(scopeInfo.root, options.selector, scopeInfo.offset, candidates);
      } catch (error) {
        return { ok: false, error: `bad selector: ${error.message}` };
      }
    } else if (options.query || options.role) {
      const q = options.query ? String(options.query).trim().toLowerCase() : '';
      const r = options.role ? String(options.role).trim().toLowerCase() : '';
      const rawCandidates = [];
      collectDeepElements(scopeInfo.root, null, scopeInfo.offset, rawCandidates);
      const overlaySet = collectOverlayElementSet(scopeInfo.root);
      const scored = [];
      for (const item of rawCandidates) {
        const sc = matchCandidateScore(item.el, q, r, overlaySet);
        if (sc >= 0) scored.push({ ...item, sc });
      }
      scored.sort((a, b) => b.sc - a.sc);
      candidates = scored;
    } else {
      return { ok: false, error: 'find requires query, role, or selector' };
    }

    for (const { el, frameOffset } of candidates) {
      if (matches.length >= limit) break;
      if (isHidden(el)) continue;
      const ref = refFor(el, frameOffset);
      const rect = el.getBoundingClientRect();
      matches.push({
        ref,
        role: roleOf(el),
        name: accessibleName(el),
        tag: el.tagName.toLowerCase(),
        rect: {
          x: Math.round(rect.x + (frameOffset ? frameOffset.x : 0)),
          y: Math.round(rect.y + (frameOffset ? frameOffset.y : 0)),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
      });
    }
    return { ok: true, matches, count: matches.length };
  }

  // ── unified element & point resolution (ref / selector / text+role) ────────
  function resolveTargetEntry(options = {}) {
    if (options.ref != null) {
      const key = normalizeRefKey(options.ref);
      const entry = key ? state.elementMap[key] : null;
      if (!entry) return { ok: false, error: `unknown ref ${key || options.ref} — call read_page/find again` };
      if (!entry.el || !entry.el.isConnected) return { ok: false, error: 'element is no longer in the document' };
      return { ok: true, el: entry.el, frameOffset: entry.frameOffset || { x: 0, y: 0 } };
    }
    const scopeInfo = options.scope
      ? resolveScopeRoot(options.scope)
      : { root: document, offset: { x: 0, y: 0 } };
    if (!scopeInfo.root) return { ok: false, error: `scope not found: ${options.scope}` };

    if (options.selector) {
      try {
        document.querySelector(options.selector);
      } catch (error) {
        return { ok: false, error: `bad selector: ${error.message}` };
      }
      const hit = deepQueryFirst(scopeInfo.root, options.selector, scopeInfo.offset);
      if (!hit) return { ok: false, error: `selector not found: ${options.selector}` };
      return { ok: true, el: hit.el, frameOffset: hit.frameOffset };
    }

    if (options.text || options.role) {
      const searchRoot = scopeInfo.root === document ? (document.body || document.documentElement) : scopeInfo.root;
      const q = options.text ? String(options.text).trim().toLowerCase() : '';
      const r = options.role ? String(options.role).trim().toLowerCase() : '';
      const rawCandidates = [];
      collectDeepElements(searchRoot, null, scopeInfo.offset, rawCandidates);
      const overlaySet = collectOverlayElementSet(searchRoot);
      let best = null;
      let bestScore = -1;
      for (const item of rawCandidates) {
        const sc = matchCandidateScore(item.el, q, r, overlaySet);
        if (sc > bestScore) {
          bestScore = sc;
          best = item;
        }
      }
      if (!best) {
        const desc = [options.role ? `role="${options.role}"` : '', options.text ? `text="${options.text}"` : ''].filter(Boolean).join(' ');
        return { ok: false, error: `target element not found for ${desc}` };
      }
      return { ok: true, el: best.el, frameOffset: best.frameOffset };
    }

    return { ok: false, error: 'provide ref, selector, text/role, or x/y coordinates' };
  }

  async function resolvePointForEntry(resolved) {
    if (!resolved.ok) return resolved;
    let { el, frameOffset } = resolved;
    el.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
    await settleLayout();
    let rect = el.getBoundingClientRect();
    // Custom element hosts with closed/open shadow buttons may have 0x0 host rect
    if (rect.width === 0 && rect.height === 0) {
      const shadow = getShadow(el);
      if (shadow) {
        const child = shadow.querySelector?.('button, a, input, [role="button"], *');
        if (child) {
          el = child;
          rect = child.getBoundingClientRect();
        }
      }
    }
    if (rect.width === 0 && rect.height === 0) {
      return { ok: false, error: 'element has zero size (hidden?)' };
    }
    const ref = refFor(el, frameOffset);
    return {
      ok: true,
      ref,
      x: Math.round(rect.left + rect.width / 2 + (frameOffset ? frameOffset.x : 0)),
      y: Math.round(rect.top + rect.height / 2 + (frameOffset ? frameOffset.y : 0)),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      tag: el.tagName.toLowerCase(),
      name: accessibleName(el),
    };
  }

  async function resolveRef(ref) {
    return resolvePointForEntry(resolveTargetEntry({ ref }));
  }

  async function resolveSelector(selector) {
    return resolvePointForEntry(resolveTargetEntry({ selector }));
  }

  async function resolveTarget(options = {}) {
    return resolvePointForEntry(resolveTargetEntry(options));
  }

  // ── targeted inner-container scroll ────────────────────────────────────────
  function findScrollableContainer(startEl) {
    let cur = startEl;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
      if (cur.scrollHeight > cur.clientHeight + 2 || cur.scrollWidth > cur.clientWidth + 2) {
        const style = cur.ownerDocument?.defaultView?.getComputedStyle?.(cur);
        const oy = style?.overflowY || '';
        const ox = style?.overflowX || '';
        if (/auto|scroll|overlay/i.test(oy) || /auto|scroll|overlay/i.test(ox) || !style) {
          return cur;
        }
      }
      const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
      cur = cur.parentElement || (root && root.host ? root.host : null);
    }
    return null;
  }

  async function scrollTarget(options = {}) {
    const resolved = resolveTargetEntry(options);
    if (!resolved.ok) return resolved;
    const { el, frameOffset } = resolved;
    const deltaY = Number(options.deltaY || 0);
    const deltaX = Number(options.deltaX || 0);
    const scroller = findScrollableContainer(el) || (el.scrollHeight > el.clientHeight + 2 ? el : null);
    if (scroller) {
      if (typeof scroller.scrollBy === 'function') {
        scroller.scrollBy({ left: deltaX, top: deltaY, behavior: 'instant' });
      } else {
        scroller.scrollTop = (scroller.scrollTop || 0) + deltaY;
        scroller.scrollLeft = (scroller.scrollLeft || 0) + deltaX;
      }
      scroller.dispatchEvent?.(new Event('scroll', { bubbles: false }));
      const sRef = refFor(scroller, frameOffset);
      state.lastInnerScroll = `ref=${sRef}@${Math.round(scroller.scrollTop || 0)}`;
      const rect = scroller.getBoundingClientRect();
      return {
        ok: true,
        scrolledContainer: true,
        scrollTop: Math.round(scroller.scrollTop || 0),
        x: Math.round(rect.left + rect.width / 2 + (frameOffset ? frameOffset.x : 0)),
        y: Math.round(rect.top + rect.height / 2 + (frameOffset ? frameOffset.y : 0)),
      };
    }
    const pt = await resolvePointForEntry(resolved);
    if (!pt.ok) return pt;
    return { ok: true, scrolledContainer: false, x: pt.x, y: pt.y };
  }

  // ── panel-chat page context ────────────────────────────────────────────────
  function pageSnapshot(options = {}) {
    const maxText = Math.min(Number(options.maxText) || 2500, 6000);
    const maxEls = Math.min(Number(options.maxElements) || 30, 80);
    const text = String((document.body && document.body.innerText) || '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, maxText);
    const interactive = [];
    const raw = [];
    collectDeepElements(
      document.body || document.documentElement,
      'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="checkbox"], [contenteditable="true"], [onclick]',
      { x: 0, y: 0 },
      raw,
    );
    for (const { el, frameOffset } of raw) {
      if (interactive.length >= maxEls) break;
      if (isHidden(el)) continue;
      interactive.push({
        ref: refFor(el, frameOffset),
        role: roleOf(el),
        name: (accessibleName(el) || '').slice(0, 80),
      });
    }
    return {
      ok: true,
      url: location.href,
      title: document.title,
      text,
      interactive,
    };
  }

  // ── form input (inputs + selects + checkboxes + modern rich-text editors) ──
  async function formInput(options = {}) {
    const resolved = resolveTargetEntry(options);
    if (!resolved.ok) {
      // Preserve legacy error wording when ref/selector misses
      if (options.ref != null) return { ok: false, error: resolved.error };
      return { ok: false, error: resolved.error || 'element not found' };
    }
    let { el } = resolved;
    if (!el) return { ok: false, error: 'element not found' };
    if (!el.isConnected) return { ok: false, error: 'element detached' };

    // Unwrap <label> to its associated form control when targeted by label text
    if (el.tagName && el.tagName.toLowerCase() === 'label') {
      const ctrl = el.control || el.querySelector?.('input, textarea, select');
      if (ctrl) el = ctrl;
    }

    const tag = el.tagName.toLowerCase();
    const value = options.value;

    if (tag === 'select') {
      const opt = Array.from(el.options).find((o) => o.value === String(value) || o.textContent.trim() === String(value));
      if (!opt) return { ok: false, error: `option not found: ${value}` };
      el.value = opt.value;
      fire(el, 'change');
      fire(el, 'input');
      return { ok: true, value: el.value, selectedText: opt.textContent.trim() };
    }
    if (el.type === 'checkbox' || el.type === 'radio') {
      el.checked = Boolean(value);
      fire(el, 'change');
      fire(el, 'input');
      return { ok: true, checked: el.checked };
    }
    if (el.isContentEditable) {
      const str = String(value ?? '');
      el.focus?.();
      try {
        const win = el.ownerDocument?.defaultView;
        const sel = win?.getSelection?.();
        if (sel && el.ownerDocument?.createRange) {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch (_) { /* mock DOM without Selection API */ }

      // 1. Always fire cancelable InputEvent('beforeinput') first: Blink's
      //    JS-invoked execCommand('insertText') does NOT emit beforeinput, which
      //    leaves Lexical / Slate / CKEditor state machines empty!
      let prevented = false;
      try {
        if (typeof InputEvent === 'function') {
          const bi = new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: str === '' ? 'deleteContentBackward' : 'insertText',
            data: str === '' ? null : str,
          });
          prevented = !el.dispatchEvent(bi);
        }
      } catch (_) { /* mock Event environment */ }

      // 2. Unless the framework cancelled beforeinput to render its own VDOM,
      //    apply native execCommand('insertText') and fall back to textContent
      //    when the tab is an unfocused background tab without CDP focus emulation.
      if (!prevented) {
        let applied = false;
        if (typeof el.ownerDocument?.execCommand === 'function') {
          try {
            applied = str === ''
              ? el.ownerDocument.execCommand('delete', false, null)
              : el.ownerDocument.execCommand('insertText', false, str);
          } catch (_) {
            applied = false;
          }
        }
        const currentAfterExec = String(el.innerText ?? el.textContent ?? '').replace(/\r?\n$/, '');
        if (!applied || (str && !currentAfterExec.includes(str.split('\n')[0])) || (!str && currentAfterExec.length > 0)) {
          el.textContent = str;
          try {
            if (typeof InputEvent === 'function') {
              el.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: false,
                inputType: str === '' ? 'deleteContentBackward' : 'insertText',
                data: str === '' ? null : str,
              }));
            } else {
              fire(el, 'input');
            }
          } catch (_) {
            fire(el, 'input');
          }
        }
      }
      if (prevented) {
        // Let frameworks (Lexical / Slate / ProseMirror) flush scheduled VDOM updates before reading innerText.
        await new Promise((r) => setTimeout(r, 0));
      }
      return { ok: true, value: String(el.innerText ?? el.textContent ?? '').replace(/\n$/, '') };
    }

    // text-like inputs & textarea
    el.focus?.();
    setNativeValue(el, String(value));
    fire(el, 'input');
    fire(el, 'change');
    return { ok: true, value: el.value };
  }

  function setNativeValue(el, value) {
    const proto = el.tagName.toLowerCase() === 'textarea'
      ? (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null)
      : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null);
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
  }

  function fire(el, type) {
    el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  }

  // ── file input tagging (for CDP DOM.setFileInputFiles by ref) ──────────────
  function resolveFileInputElement(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'file') return el;
    if (el.tagName === 'LABEL' && el.control && el.control.tagName === 'INPUT' && String(el.control.type || '').toLowerCase() === 'file') {
      return el.control;
    }
    const innerHit = deepQueryFirst(el, 'input[type="file"]');
    return innerHit ? innerHit.el : null;
  }

  function tagFileInput(options = {}) {
    const token = String(options.token || '');
    if (!token) return { ok: false, error: 'tagFileInput requires token' };
    if (options.ref == null) return { ok: false, error: 'tagFileInput requires ref' };
    const key = normalizeRefKey(options.ref);
    const entry = key ? state.elementMap[key] : null;
    if (!entry) return { ok: false, error: `unknown ref ${key || options.ref} — call read_page/find again` };
    const rawEl = entry.el;
    if (!rawEl || !rawEl.isConnected) return { ok: false, error: 'element is no longer in the document' };
    const target = resolveFileInputElement(rawEl);
    if (!target) return { ok: false, error: `ref ${key || options.ref} is not an <input type="file"> element` };
    target.setAttribute('data-agentlimb-upload-target', token);
    return {
      ok: true,
      multiple: Boolean(target.multiple),
      accept: target.getAttribute('accept') || '',
    };
  }

  function untagFileInput(options = {}) {
    const token = String(options.token || '');
    if (!token) return { ok: true };
    const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(token) : token.replace(/"/g, '\\"');
    const attrSelector = `[data-agentlimb-upload-target="${esc}"]`;
    const hits = [];
    collectDeepElements(document, attrSelector, { x: 0, y: 0 }, hits);
    for (const { el } of hits) el.removeAttribute('data-agentlimb-upload-target');
    return { ok: true };
  }

  // ── wait ───────────────────────────────────────────────────────────────────
  function waitFor(options = {}) {
    const timeout = Math.min(Number(options.timeout) || 10000, 30000);
    const condition = options.condition
      || (options.selector ? 'visible' : 'page_load');
    const started = Date.now();

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        clearInterval(poll);
        observer.disconnect();
        resolve({ ok: false, error: `timeout after ${timeout}ms waiting for ${condition}` });
      }, timeout);

      const observer = new MutationObserver(check);
      const poll = setInterval(check, 120);
      function check() {
        let satisfied = false;
        try {
          switch (condition) {
            case 'visible': {
              if (options.selector) {
                const hit = deepQueryFirst(document, options.selector);
                satisfied = !!hit && isVisibleNow(hit.el);
              } else {
                satisfied = document.readyState === 'complete';
              }
              break;
            }
            case 'hidden': {
              if (options.selector) {
                const hit = deepQueryFirst(document, options.selector);
                satisfied = !hit || !isVisibleNow(hit.el);
              }
              break;
            }
            case 'exists':
              satisfied = options.selector ? !!deepQueryFirst(document, options.selector) : false;
              break;
            case 'url_contains':
              satisfied = location.href.includes(options.text || '');
              break;
            case 'page_contains':
              satisfied = (document.body?.innerText || document.body?.textContent || '').includes(options.text || '');
              break;
            case 'page_load':
              satisfied = document.readyState === 'complete';
              break;
            default:
              satisfied = false;
          }
        } catch (_) { satisfied = false; }

        if (satisfied || Date.now() - started >= timeout) {
          clearTimeout(timer);
          clearInterval(poll);
          observer.disconnect();
          resolve({ ok: satisfied, condition, waitedMs: Date.now() - started });
        }
      }
      function isVisibleNow(el) {
        if (isHidden(el)) return false;
        const r = el.getBoundingClientRect();
        return (r.width > 0 && r.height > 0) || !!getShadow(el);
      }
      observer.observe(document, { subtree: true, childList: true, attributes: true });
      check();
    });
  }

  // ── lightweight state digest + zero-turn overlay ref hydration ─────────────
  function fastHash(str) {
    let h = 2166136261;
    const len = str.length;
    const step = len > 4096 ? Math.ceil(len / 4096) : 1;
    for (let i = 0; i < len; i += step) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function describeActiveElement(rawEl) {
    let el = rawEl;
    // Pierce activeElement inside open/closed Shadow DOM
    while (el) {
      const sh = getShadow(el);
      if (sh && sh.activeElement && sh.activeElement !== el) el = sh.activeElement;
      else break;
    }
    if (!el || el === document.body || el === document.documentElement) {
      return { active: '', inputHash: '', inputLen: 0, inputSensitive: false };
    }
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    const role = roleOf(el);
    const name = accessibleName(el).slice(0, 40);
    const idPart = el.id ? `#${String(el.id).slice(0, 24)}` : '';
    const active = `${role || tag}${idPart}${name ? `("${name}")` : ''}`;
    const sensitive = isSensitive(el);
    let rawVal = '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (el.type === 'checkbox' || el.type === 'radio') {
        rawVal = el.checked ? '1' : '0';
      } else {
        rawVal = String(el.value ?? '');
      }
    } else if (el.isContentEditable) {
      rawVal = String(el.innerText ?? el.textContent ?? '');
    }
    return {
      active,
      inputHash: rawVal ? fastHash(rawVal) : '',
      inputLen: sensitive ? (rawVal ? 1 : 0) : rawVal.length,
      inputSensitive: sensitive,
    };
  }

  function stateDigest() {
    const bodyText = String(document.body?.textContent || '');
    const focusInfo = describeActiveElement(document.activeElement);
    const dialogs = [];
    const alerts = [];
    let dialogInteractive;
    try {
      const overlayHits = [];
      if (document.body) {
        collectDeepElements(document.body, OVERLAY_SELECTOR, { x: 0, y: 0 }, overlayHits);
      }
      const visibleOverlays = [];
      for (const hit of overlayHits) {
        if (isHidden(hit.el)) continue;
        visibleOverlays.push(hit);
        const role = roleOf(hit.el);
        const isModal = role === 'dialog' || role === 'alertdialog' || hit.el.tagName === 'DIALOG';
        if (isModal && dialogs.length < 3) {
          const label = accessibleName(hit.el) || fullText(hit.el).slice(0, 48) || 'dialog';
          dialogs.push(label.slice(0, 48));
        }
      }
      if (visibleOverlays.length > 0) {
        const topOverlay = visibleOverlays[visibleOverlays.length - 1];
        const controls = [];
        const rawControls = [];
        collectDeepElements(topOverlay.el, null, topOverlay.frameOffset, rawControls);
        for (const { el, frameOffset } of rawControls) {
          if (controls.length >= 16) break;
          if (isHidden(el) || !isInteractive(el)) continue;
          const tag = el.tagName ? el.tagName.toLowerCase() : '';
          if (tag === 'label' && (el.control || el.htmlFor || el.querySelector?.('input, textarea, select'))) continue;
          const role = roleOf(el);
          if (role === 'generic' && !el.hasAttribute?.('onclick') && !el.isContentEditable) continue;
          controls.push({
            ref: refFor(el, frameOffset),
            role,
            name: accessibleName(el).slice(0, 60),
          });
        }
        if (controls.length > 0) dialogInteractive = controls;
      }
    } catch (_) { /* minimal DOM */ }
    try {
      const alertEls = document.querySelectorAll('[role="alert"], [aria-live="assertive"]');
      for (const el of alertEls) {
        if (alerts.length >= 2) break;
        if (isHidden(el)) continue;
        const msg = fullText(el).slice(0, 80);
        if (msg) alerts.push(msg);
      }
    } catch (_) { /* minimal DOM */ }
    let checkedCount = 0;
    try {
      checkedCount = document.querySelectorAll(
        'input:checked, [aria-checked="true"], [aria-expanded="true"], [aria-selected="true"]',
      ).length;
    } catch (_) { /* minimal DOM */ }
    let nodeCount = 0;
    try {
      nodeCount = document.getElementsByTagName('*').length;
    } catch (_) { /* minimal DOM */ }

    return {
      ok: true,
      readyState: String(document.readyState || ''),
      url: String(location.href || ''),
      title: String(document.title || ''),
      scrollX: Math.round(Number(window.scrollX || 0)),
      scrollY: Math.round(Number(window.scrollY || 0)),
      innerScroll: state.lastInnerScroll,
      active: focusInfo.active,
      inputHash: focusInfo.inputHash,
      inputLen: focusInfo.inputLen,
      inputSensitive: focusInfo.inputSensitive,
      dialogs,
      alerts,
      ...(dialogInteractive ? { dialogInteractive } : {}),
      checkedCount,
      nodeCount,
      textLen: bodyText.length,
      textHash: fastHash(bodyText),
    };
  }

  // ── message router ──────────────────────────────────────────────────────────
  async function ensureDomReady(maxWaitMs = 1200) {
    if (document.readyState !== 'loading' || typeof document.addEventListener !== 'function') return;
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        document.removeEventListener?.('DOMContentLoaded', done);
        resolve();
      };
      const timer = setTimeout(done, maxWaitMs);
      document.addEventListener('DOMContentLoaded', done, { once: true });
    });
  }

  async function dispatchMessage(message) {
    try {
      const t = message && message.type;
      if (
        t === 'AGENTLIMB_READ_PAGE'
        || t === 'AGENTLIMB_FIND'
        || t === 'AGENTLIMB_RESOLVE_REF'
        || t === 'AGENTLIMB_RESOLVE_SELECTOR'
        || t === 'AGENTLIMB_RESOLVE_TARGET'
        || t === 'AGENTLIMB_FORM_INPUT'
      ) {
        await ensureDomReady();
      }
      switch (t) {
        case 'AGENTLIMB_PING':
          return { ok: true, pong: true, frame: 'ax' };
        case 'AGENTLIMB_READ_PAGE':
          return buildTree(message.options || {});
        case 'AGENTLIMB_FIND':
          return findElements(message.options || {});
        case 'AGENTLIMB_RESOLVE_REF':
          return resolveRef(message.ref);
        case 'AGENTLIMB_RESOLVE_SELECTOR':
          return resolveSelector(message.selector);
        case 'AGENTLIMB_RESOLVE_TARGET':
          return resolveTarget(message.options || {});
        case 'AGENTLIMB_SCROLL_TARGET':
          return scrollTarget(message.options || {});
        case 'AGENTLIMB_PAGE_SNAPSHOT':
          return pageSnapshot(message.options || {});
        case 'AGENTLIMB_STATE_DIGEST':
          return stateDigest();
        case 'AGENTLIMB_FORM_INPUT':
          return formInput(message.options || {});
        case 'AGENTLIMB_TAG_FILE_INPUT':
          return tagFileInput(message.options || {});
        case 'AGENTLIMB_UNTAG_FILE_INPUT':
          return untagFileInput(message.options || {});
        case 'AGENTLIMB_WAIT':
          return await waitFor(message.options || {});
        default:
          return { ok: false, error: `unknown ax message: ${message && message.type}` };
      }
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) };
    }
  }
  window.__agentlimbDispatch = dispatchMessage;

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    if (window.__agentlimbAXHandler) {
      chrome.runtime.onMessage.removeListener(window.__agentlimbAXHandler);
    }
    const handler = function (message, _sender, sendResponse) {
      dispatchMessage(message)
        .then(sendResponse)
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    };
    window.__agentlimbAXHandler = handler;
    chrome.runtime.onMessage.addListener(handler);
  }
})();
