/**
 * AgentLimb Tab Marker
 *
 * Manages the visual grouping and busy indicator (hourglass) for tabs
 * driven by AI agents.
 *
 * Speed invariant: once a tab is already recorded in the active orange group
 * for its window, subsequent tool calls in the same task short-circuit in 0ms
 * without extra chrome.tabGroups IPC round-trips.
 */

export function createTabMarker({ ungroupDelayMs = 600, taskIdleDelayMs = 8000 } = {}) {
  const markedTabIds = new Set();
  const windowGroups = new Map(); // windowId -> groupId
  let isBusy = false;
  let isOperating = false;
  let ungroupTimer = null;
  let idleTimer = null;

  async function ensureGroup(tab) {
    if (!chrome.tabGroups?.query || !chrome.tabs?.group) return null;
    try {
      const knownGroupId = tab.windowId != null ? windowGroups.get(tab.windowId) : null;
      if (knownGroupId != null && tab.groupId === knownGroupId) {
        return knownGroupId;
      }

      // Check if the tab is already in an orange AgentLimb group
      if (tab.groupId && tab.groupId !== -1) {
        try {
          const group = await chrome.tabGroups.get(tab.groupId);
          if (group && groupColorMatch(group) && /^(⏳ )?AgentLimb$/.test(group.title || '')) {
            if (tab.windowId != null) windowGroups.set(tab.windowId, group.id);
            return group.id;
          }
        } catch (_) { /* continue */ }
      }

      // Find an existing orange AgentLimb group in the same window
      const groups = await chrome.tabGroups.query({ windowId: tab.windowId });
      const existing = groups.find((g) => groupColorMatch(g) && /^(⏳ )?AgentLimb$/.test(g.title || ''));

      const groupId = await chrome.tabs.group({
        tabIds: [tab.id],
        ...(existing ? { groupId: existing.id } : { createProperties: { windowId: tab.windowId } }),
      });

      const title = (isBusy || isOperating) ? '⏳ AgentLimb' : 'AgentLimb';
      await chrome.tabGroups.update(groupId, { title, color: 'orange', collapsed: false });
      if (tab.windowId != null) windowGroups.set(tab.windowId, groupId);
      return groupId;
    } catch (_) {
      return null;
    }
  }

  function groupColorMatch(group) {
    return group && group.color === 'orange';
  }

  function cancelTimers() {
    if (ungroupTimer != null) {
      clearTimeout(ungroupTimer);
      ungroupTimer = null;
    }
    if (idleTimer != null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  async function updateGroupTitles(title) {
    if (!chrome.tabGroups?.query) return;
    try {
      const groups = await chrome.tabGroups.query({});
      for (const group of groups) {
        if (!groupColorMatch(group) || !/^(⏳ )?AgentLimb$/.test(group.title || '')) continue;
        if (group.title !== title) {
          await chrome.tabGroups.update(group.id, { title });
        }
      }
    } catch (_) { /* cosmetic */ }
  }

  async function ungroupAll() {
    cancelTimers();
    const tabIds = [...markedTabIds];
    markedTabIds.clear();
    windowGroups.clear();

    if (chrome.tabs?.ungroup) {
      if (tabIds.length) {
        await chrome.tabs.ungroup(tabIds).catch(() => {});
      }
      if (chrome.tabGroups?.query) {
        try {
          const groups = await chrome.tabGroups.query({});
          for (const group of groups) {
            if (!groupColorMatch(group) || !/^(⏳ )?AgentLimb$/.test(group.title || '')) continue;
            if (chrome.tabs?.query) {
              const inGroup = await chrome.tabs.query({ groupId: group.id }).catch(() => []);
              const ids = inGroup.map((t) => t.id).filter(Boolean);
              if (ids.length) {
                await chrome.tabs.ungroup(ids).catch(() => {});
              }
            }
          }
        } catch (_) { /* cosmetic */ }
      }
    }
  }

  async function mark(tab) {
    if (!tab?.id) return;
    cancelTimers();
    if (markedTabIds.has(tab.id)) {
      const knownGroupId = tab.windowId != null ? windowGroups.get(tab.windowId) : null;
      if (knownGroupId != null && (tab.groupId === knownGroupId || tab.groupId == null)) {
        return;
      }
    }
    markedTabIds.add(tab.id);
    await ensureGroup(tab);
  }

  async function updateState({ busy = false, operating = false } = {}) {
    isBusy = Boolean(busy);
    isOperating = Boolean(operating);

    if (isBusy) {
      cancelTimers();
      await updateGroupTitles('⏳ AgentLimb');
    } else if (isOperating) {
      if (ungroupTimer != null) {
        clearTimeout(ungroupTimer);
        ungroupTimer = null;
      }
      await updateGroupTitles('⏳ AgentLimb');
      if (idleTimer == null && taskIdleDelayMs > 0) {
        idleTimer = setTimeout(() => {
          idleTimer = null;
          isOperating = false;
          void ungroupAll();
        }, taskIdleDelayMs);
      }
    } else {
      cancelTimers();
      if (ungroupDelayMs > 0) {
        ungroupTimer = setTimeout(() => {
          ungroupTimer = null;
          void ungroupAll();
        }, ungroupDelayMs);
      } else {
        await ungroupAll();
      }
    }
  }

  async function setBusy(busy, operating = busy) {
    return updateState({ busy: Boolean(busy), operating: Boolean(operating) });
  }

  async function clear() {
    isBusy = false;
    isOperating = false;
    cancelTimers();
    await ungroupAll();
  }

  async function recover() {
    isBusy = false;
    isOperating = false;
    cancelTimers();
    await ungroupAll();
  }

  return {
    mark,
    setBusy,
    updateState,
    clear,
    recover,
    ungroupAll,
    get isBusy() { return isBusy; },
    get isOperating() { return isOperating; },
  };
}
