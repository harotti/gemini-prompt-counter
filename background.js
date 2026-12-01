(() => {
  'use strict';

  const STORAGE_KEY = 'gemini_ai_plus_counter_v2';

  function updateBadgeFromState(state) {
    if (!state || typeof state !== 'object') {
      chrome.action.setBadgeText({ text: '' });
      return;
    }

    const now = Date.now();
    const cat = state.lastDetectedCategory === 'flash' ? 'flash' : 'pro';
    const bucket = state[cat];
    if (!bucket) return;

    const locked = !!(bucket.lockedUntil && bucket.lockedUntil > now);
    const expired = bucket.windowEndsAt && now >= bucket.windowEndsAt;
    const used = expired ? 0 : (bucket.windowUsed || 0);

    chrome.action.setBadgeText({ text: locked ? '!' : (used > 0 ? String(used) : '0') });
    chrome.action.setBadgeBackgroundColor({
      color: locked ? '#d93025' : (cat === 'flash' ? '#1e8e3e' : '#1a73e8')
    });
    if (chrome.action.setBadgeTextColor) {
      chrome.action.setBadgeTextColor({ color: '#ffffff' });
    }
  }

  function refreshBadge() {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      updateBadgeFromState(res ? res[STORAGE_KEY] : null);
    });
  }

  chrome.runtime.onInstalled.addListener(refreshBadge);
  chrome.runtime.onStartup.addListener(refreshBadge);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEY]) {
      updateBadgeFromState(changes[STORAGE_KEY].newValue);
    }
  });
})();
