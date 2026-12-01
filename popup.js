(() => {
  'use strict';

  const STORAGE_KEY = 'gemini_ai_plus_counter_v2';

  const DEFAULT_STATE = {
    windowHours: 5,
    pro: { windowLimit: 50, dailyLimit: 100, windowUsed: 0, windowEndsAt: null, dailyUsed: 0 },
    flash: { windowLimit: 200, dailyLimit: 500, windowUsed: 0, windowEndsAt: null, dailyUsed: 0 },
    dailyDateKey: getTodayKey(),
    totalProAllTime: 0,
    totalFlashAllTime: 0,
    lastDetectedLabel: 'Pro / Thinking',
    lastDetectedCategory: 'pro',
    collapsed: false
  };

  let state = cloneDefaultState();

  function cloneDefaultState() {
    return {
      windowHours: DEFAULT_STATE.windowHours,
      pro: { ...DEFAULT_STATE.pro },
      flash: { ...DEFAULT_STATE.flash },
      dailyDateKey: getTodayKey(),
      totalProAllTime: 0,
      totalFlashAllTime: 0,
      lastDetectedLabel: 'Pro / Thinking',
      lastDetectedCategory: 'pro',
      collapsed: false
    };
  }

  function getTodayKey() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getMsUntilMidnight() {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    return Math.max(0, midnight.getTime() - now.getTime());
  }

  function formatDuration(ms) {
    if (ms === null || ms === undefined || ms <= 0) return '00:00:00';
    const totalSec = Math.floor(ms / 1000);
    const h = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const s = String(totalSec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  function mergeState(saved) {
    const base = cloneDefaultState();
    if (!saved || typeof saved !== 'object') return base;
    return {
      ...base,
      ...saved,
      pro: { ...base.pro, ...(saved.pro || {}) },
      flash: { ...base.flash, ...(saved.flash || {}) }
    };
  }

  function saveState() {
    chrome.storage.local.set({ [STORAGE_KEY]: state });
  }

  function reconcileTimers(shouldSave = true) {
    let changed = false;
    const now = Date.now();
    const today = getTodayKey();

    if (state.dailyDateKey !== today) {
      state.dailyDateKey = today;
      state.pro.dailyUsed = 0;
      state.flash.dailyUsed = 0;
      changed = true;
    }

    for (const cat of ['pro', 'flash']) {
      if (state[cat].windowEndsAt && now >= state[cat].windowEndsAt) {
        state[cat].windowEndsAt = null;
        state[cat].windowUsed = 0;
        changed = true;
      }
    }

    if (changed && shouldSave) saveState();
  }

  const $ = (id) => document.getElementById(id);

  function updateBar(barEl, pct, baseClass) {
    barEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    barEl.className = `bar-fill ${baseClass}`;
    if (pct >= 90) barEl.classList.add('danger');
    else if (pct >= 70) barEl.classList.add('warn');
  }

  function render() {
    reconcileTimers(true);
    const now = Date.now();
    const activeCat = state.lastDetectedCategory === 'flash' ? 'flash' : 'pro';

    const badge = $('model-badge');
    badge.textContent = state.lastDetectedLabel || (activeCat === 'flash' ? 'Flash' : 'Pro / Thinking');
    badge.className = `badge ${activeCat}`;

    $('box-pro').classList.toggle('active-pro', activeCat === 'pro');
    $('box-flash').classList.toggle('active-flash', activeCat === 'flash');

    const proActive = !!state.pro.windowEndsAt;
    $('dot-pro').classList.toggle('idle', !proActive);
    const proTimerEl = $('pro-timer');
    proTimerEl.textContent = proActive ? formatDuration(Math.max(0, state.pro.windowEndsAt - now)) : 'Okno gotowe';
    proTimerEl.className = `timer ${proActive ? 'running-pro' : ''}`;
    $('pro-win-val').textContent = `${state.pro.windowUsed} / ${state.pro.windowLimit}`;
    $('pro-day-val').textContent = `Dzień: ${state.pro.dailyUsed} / ${state.pro.dailyLimit}`;
    updateBar($('pro-bar'), (state.pro.windowUsed / Math.max(1, state.pro.windowLimit)) * 100, 'pro');

    const flashActive = !!state.flash.windowEndsAt;
    $('dot-flash').classList.toggle('idle', !flashActive);
    const flashTimerEl = $('flash-timer');
    flashTimerEl.textContent = flashActive ? formatDuration(Math.max(0, state.flash.windowEndsAt - now)) : 'Okno gotowe';
    flashTimerEl.className = `timer ${flashActive ? 'running-flash' : ''}`;
    $('flash-win-val').textContent = `${state.flash.windowUsed} / ${state.flash.windowLimit}`;
    $('flash-day-val').textContent = `Dzień: ${state.flash.dailyUsed} / ${state.flash.dailyLimit}`;
    updateBar($('flash-bar'), (state.flash.windowUsed / Math.max(1, state.flash.windowLimit)) * 100, 'flash');

    $('window-info').textContent = `Okno: ${state.windowHours}h`;
    $('midnight-info').textContent = `Reset dnia za ${formatDuration(getMsUntilMidnight())}`;
  }

  function adjustCount(category, delta) {
    reconcileTimers(false);
    const bucket = state[category];
    if (!bucket) return;

    if (delta > 0 && !bucket.windowEndsAt) {
      bucket.windowEndsAt = Date.now() + state.windowHours * 3600 * 1000;
    }
    bucket.windowUsed = Math.max(0, bucket.windowUsed + delta);
    bucket.dailyUsed = Math.max(0, bucket.dailyUsed + delta);
    if (delta > 0) {
      if (category === 'pro') state.totalProAllTime += delta;
      else state.totalFlashAllTime += delta;
    }
    saveState();
    render();
  }

  function resetWindow(category) {
    if (!state[category]) return;
    state[category].windowUsed = 0;
    state[category].windowEndsAt = null;
    saveState();
    render();
  }

  $('toggle-settings').addEventListener('click', () => {
    const panel = $('settings-panel');
    panel.classList.toggle('open');
    $('inp-hours').value = state.windowHours;
    $('inp-pro-win').value = state.pro.windowLimit;
    $('inp-pro-day').value = state.pro.dailyLimit;
    $('inp-flash-win').value = state.flash.windowLimit;
    $('inp-flash-day').value = state.flash.dailyLimit;
  });

  document.querySelectorAll('.btn-xs').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-cat');
      const act = btn.getAttribute('data-act');
      if (act === 'minus') adjustCount(cat, -1);
      else if (act === 'plus') adjustCount(cat, 1);
      else if (act === 'reset') resetWindow(cat);
    });
  });

  ['inp-hours', 'inp-pro-win', 'inp-pro-day', 'inp-flash-win', 'inp-flash-day'].forEach((id) => {
    $(id).addEventListener('change', () => {
      state.windowHours = Math.max(1, Math.min(24, parseInt($('inp-hours').value, 10) || 5));
      state.pro.windowLimit = Math.max(1, parseInt($('inp-pro-win').value, 10) || 50);
      state.pro.dailyLimit = Math.max(1, parseInt($('inp-pro-day').value, 10) || 100);
      state.flash.windowLimit = Math.max(1, parseInt($('inp-flash-win').value, 10) || 200);
      state.flash.dailyLimit = Math.max(1, parseInt($('inp-flash-day').value, 10) || 500);
      saveState();
      render();
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEY]?.newValue) {
      state = mergeState(changes[STORAGE_KEY].newValue);
      render();
    }
  });

  chrome.storage.local.get([STORAGE_KEY], (res) => {
    if (res && res[STORAGE_KEY]) {
      state = mergeState(res[STORAGE_KEY]);
    }
    render();
    setInterval(render, 1000);
  });
})();
