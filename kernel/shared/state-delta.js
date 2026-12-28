/**
 * Lightweight post-action page state delta comparator (Sensory Membrane Delta).
 *
 * Compares compact before/after page digests captured around mutating browser
 * actions (`computer`, `form_input`, `browser_batch`) so agents immediately
 * know what changed — receive zero-turn interactive refs (`dialogInteractive`)
 * when a modal/popover opens — or receive an explicit `UNCHANGED_STATE` warning
 * when a click/type had zero observable effect.
 */

function compactUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const tail = `${parsed.pathname || '/'}${parsed.search || ''}${parsed.hash || ''}`;
    return tail.length > 80 ? `${tail.slice(0, 77)}...` : tail;
  } catch (_) {
    return raw.length > 80 ? `${raw.slice(0, 77)}...` : raw;
  }
}

function truncate(text, max = 60) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 3)}...`;
}

function sameList(a = [], b = []) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Compute a concise delta between pre-action and post-action page state digests.
 * @param {object|null} before - Digest before action (from AGENTLIMB_STATE_DIGEST)
 * @param {object|null} after  - Digest after action (may be null if action triggered navigation)
 * @param {object} [beforeTab] - chrome.tabs.Tab snapshot before action
 * @param {object} [afterTab]  - chrome.tabs.Tab snapshot after action
 * @returns {{ changed: boolean, unchanged?: boolean, warning?: string, summary: string, dialogInteractive?: Array } | null}
 */
export function computeStateDelta(before, after, beforeTab = null, afterTab = null) {
  if (!before && !after) return null;

  const beforeUrl = before?.url || beforeTab?.url || '';
  const afterUrl = after?.url || afterTab?.url || beforeUrl;
  const beforeTitle = before?.title || beforeTab?.title || '';
  const afterTitle = after?.title || afterTab?.title || beforeTitle;
  const tabLoadingNow = !!(afterTab && afterTab.status === 'loading' && beforeTab?.status !== 'loading');

  // If the action destroyed the content script context (e.g. triggered navigation)
  // or triggered a blocking native JS dialog, report that rather than UNCHANGED_STATE.
  if (before && !after) {
    if (afterTab?.jsDialog) {
      return {
        changed: true,
        summary: `js_dialog(${afterTab.jsDialog.type}):"${truncate(afterTab.jsDialog.message, 48)}"`,
        jsDialog: afterTab.jsDialog,
      };
    }
    if (afterUrl && afterUrl !== beforeUrl) {
      return {
        changed: true,
        summary: `navigated->${compactUrl(afterUrl)}`,
      };
    }
    if (tabLoadingNow) {
      return {
        changed: true,
        summary: 'page_reloading',
      };
    }
    return null;
  }

  if (!before || !after) return null;

  const parts = [];

  if (afterTab?.jsDialog) {
    parts.push(`js_dialog(${afterTab.jsDialog.type}):"${truncate(afterTab.jsDialog.message, 48)}"`);
  }

  if (afterUrl && beforeUrl && afterUrl !== beforeUrl) {
    parts.push(`url->${compactUrl(afterUrl)}`);
  } else if (tabLoadingNow) {
    parts.push('page_loading');
  }

  if (afterTitle !== beforeTitle && afterTitle) {
    parts.push(`title:"${truncate(afterTitle, 40)}"`);
  }

  const dx = Math.round((after.scrollX || 0) - (before.scrollX || 0));
  const dy = Math.round((after.scrollY || 0) - (before.scrollY || 0));
  if (Math.abs(dx) >= 4 || Math.abs(dy) >= 4) {
    const bits = [];
    if (Math.abs(dx) >= 4) bits.push(`x${dx > 0 ? '+' : ''}${dx}`);
    if (Math.abs(dy) >= 4) bits.push(`y${dy > 0 ? '+' : ''}${dy}`);
    parts.push(`scroll(${bits.join(',')})`);
  } else if ((after.innerScroll || '') !== (before.innerScroll || '')) {
    parts.push(`inner_scroll(${truncate(after.innerScroll || 'moved', 32)})`);
  }

  const beforeFocus = before.active || '';
  const afterFocus = after.active || '';
  if (afterFocus !== beforeFocus) {
    parts.push(`focus->${truncate(afterFocus || 'none', 48)}`);
  }

  if (after.inputHash !== before.inputHash || after.inputLen !== before.inputLen) {
    if (after.inputSensitive) {
      parts.push('input:changed(redacted)');
    } else if (typeof after.inputLen === 'number' && typeof before.inputLen === 'number' && after.inputLen !== before.inputLen) {
      const diff = after.inputLen - before.inputLen;
      parts.push(`input:${diff > 0 ? '+' : ''}${diff}ch`);
    } else {
      parts.push('input:changed');
    }
  }

  const beforeDialogs = Array.isArray(before.dialogs) ? before.dialogs : [];
  const afterDialogs = Array.isArray(after.dialogs) ? after.dialogs : [];
  const openedDialogs = afterDialogs.filter((d) => !beforeDialogs.includes(d));
  const closedDialogs = beforeDialogs.filter((d) => !afterDialogs.includes(d));
  if (!sameList(beforeDialogs, afterDialogs)) {
    if (openedDialogs.length) parts.push(`dialog+:"${truncate(openedDialogs[0], 40)}"`);
    if (closedDialogs.length) parts.push(`dialog-:"${truncate(closedDialogs[0], 40)}"`);
    if (!openedDialogs.length && !closedDialogs.length) parts.push(`dialogs:${beforeDialogs.length}->${afterDialogs.length}`);
  }

  const beforeAlerts = Array.isArray(before.alerts) ? before.alerts : [];
  const afterAlerts = Array.isArray(after.alerts) ? after.alerts : [];
  const addedAlerts = afterAlerts.filter((a) => !beforeAlerts.includes(a));
  if (addedAlerts.length) {
    parts.push(`alert:"${truncate(addedAlerts[0], 56)}"`);
  }

  const beforeChecked = Number(before.checkedCount || 0);
  const afterChecked = Number(after.checkedCount || 0);
  if (afterChecked !== beforeChecked) {
    const diff = afterChecked - beforeChecked;
    parts.push(`state_toggles:${diff > 0 ? '+' : ''}${diff}`);
  }

  const beforeNodes = Number(before.nodeCount || 0);
  const afterNodes = Number(after.nodeCount || 0);
  const nodeDiff = afterNodes - beforeNodes;
  if (nodeDiff !== 0) {
    parts.push(`dom:${nodeDiff > 0 ? '+' : ''}${nodeDiff}`);
  }

  if (after.textHash !== before.textHash || after.textLen !== before.textLen) {
    const textDiff = Number(after.textLen || 0) - Number(before.textLen || 0);
    if (textDiff !== 0) {
      parts.push(`text:${textDiff > 0 ? '+' : ''}${textDiff}ch`);
    } else {
      parts.push('text:updated');
    }
  }

  // Zero-turn modal/popover ref hydration: surface newly revealed overlay controls
  // immediately so the agent can act on the next turn without calling read_page.
  let dialogInteractive;
  if (Array.isArray(after.dialogInteractive) && after.dialogInteractive.length > 0) {
    const prevRefs = new Set((before.dialogInteractive || []).map((item) => item.ref));
    const hasNewOverlay = openedDialogs.length > 0 || after.dialogInteractive.some((item) => !prevRefs.has(item.ref));
    if (hasNewOverlay) {
      dialogInteractive = after.dialogInteractive;
    }
  }

  if (parts.length === 0 && !dialogInteractive) {
    return {
      changed: false,
      unchanged: true,
      warning: 'UNCHANGED_STATE',
      summary: 'UNCHANGED_STATE: URL, focus, scroll, dialogs, inputs, and DOM did not change after action',
    };
  }

  return {
    changed: true,
    summary: parts.length ? parts.slice(0, 6).join('; ') : 'overlay_controls_revealed',
    ...(dialogInteractive ? { dialogInteractive } : {}),
    ...(afterTab?.jsDialog ? { jsDialog: afterTab.jsDialog } : {}),
  };
}
