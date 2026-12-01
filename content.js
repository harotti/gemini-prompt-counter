(() => {
  'use strict';

  if (window.__geminiPromptCounterInjected) return;
  window.__geminiPromptCounterInjected = true;

  const STORAGE_KEY = 'gemini_ai_plus_counter_v2';

  const DEFAULT_STATE = {
    windowHours: 5,
    pro: {
      windowLimit: 50,
      dailyLimit: 100,
      windowUsed: 0,
      windowEndsAt: null,
      dailyUsed: 0,
      lockedUntil: null,
      lockReason: ''
    },
    flash: {
      windowLimit: 200,
      dailyLimit: 500,
      windowUsed: 0,
      windowEndsAt: null,
      dailyUsed: 0,
      lockedUntil: null,
      lockReason: ''
    },
    dailyDateKey: getTodayKey(),
    totalProAllTime: 0,
    totalFlashAllTime: 0,
    lastDetectedLabel: 'Hydrogen',
    lastDetectedCategory: 'pro', // 'pro' (Hydrogen) | 'flash' (Automatyczny)
    collapsed: false
  };

  let state = cloneDefaultState();
  let lastCountedAt = 0;
  let lastPromptFingerprint = '';
  let lastLockToastAt = 0;

  // Szacunkowy budżet kontekstu w jednym wątku (znaki) dla wskaźnika zapełnienia kontekstu
  const CONTEXT_BUDGET_CHARS = 160000; // ~40k tokenów typowej sesji konsumenckiej

  function cloneDefaultState() {
    return {
      windowHours: DEFAULT_STATE.windowHours,
      pro: { ...DEFAULT_STATE.pro },
      flash: { ...DEFAULT_STATE.flash },
      dailyDateKey: getTodayKey(),
      totalProAllTime: 0,
      totalFlashAllTime: 0,
      lastDetectedLabel: 'Hydrogen',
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

  function loadState(callback) {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        if (res && res[STORAGE_KEY]) {
          state = mergeState(res[STORAGE_KEY]);
        }
        reconcileTimers(false);
        if (callback) callback();
      });
    } else {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) state = mergeState(JSON.parse(raw));
      } catch (_) {}
      reconcileTimers(false);
      if (callback) callback();
    }
  }

  function saveState() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ [STORAGE_KEY]: state });
    } else {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (_) {}
    }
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
      if (state[cat].lockedUntil && now >= state[cat].lockedUntil) {
        state[cat].lockedUntil = null;
        state[cat].lockReason = '';
        changed = true;
      }
    }

    if (changed && shouldSave) {
      saveState();
    }
    return changed;
  }

  /**
   * Analizuje długość bieżącego wątku na podstawie wiadomości użytkownika i odpowiedzi modelu w DOM
   * oraz wylicza wagę pojedynczego zapytania (1x - 4x) wynikającą z rosnącego kontekstu.
   */
  function analyzeThreadContext() {
    const userTurns = document.querySelectorAll('user-query, [data-test-id="user-query"]');
    const modelTurns = document.querySelectorAll('model-response, [data-test-id="model-response"]');

    let totalChars = 0;
    userTurns.forEach((el) => {
      totalChars += (el.innerText || '').length;
    });
    modelTurns.forEach((el) => {
      totalChars += (el.innerText || '').length;
    });

    const turnsCount = userTurns.length;
    const estTokens = Math.round(totalChars / 3.8);

    // Mnożnik kosztu kolejnego promptu przy rosnącym kontekście rozmowy
    let weight = 1.0;
    let level = 'low'; // 'low' | 'mid' | 'high'
    if (totalChars >= 120000 || turnsCount >= 22) {
      weight = 3.0;
      level = 'high';
    } else if (totalChars >= 65000 || turnsCount >= 14) {
      weight = 2.0;
      level = 'high';
    } else if (totalChars >= 25000 || turnsCount >= 7) {
      weight = 1.5;
      level = 'mid';
    }

    const pct = Math.min(100, Math.round((totalChars / CONTEXT_BUDGET_CHARS) * 100));

    return {
      turns: turnsCount,
      chars: totalChars,
      estTokens,
      weight,
      level,
      pct
    };
  }

  /**
   * Wykrywa wybrany tryb w interfejsie Gemini:
   * - 'pro' (niebieska pula): Hydrogen / Pro / Thinking / Myślący / Deep Research
   * - 'flash' (zielona pula): Automatyczny / Auto / Flash / Szybki
   */
  function detectModelInfo() {
    const selectors = [
      '[data-test-id="bard-mode-menu-button"]',
      'button[data-test-id*="mode"]',
      '.gds-mode-switch-button',
      '[class*="mode-switcher"] button',
      '[class*="model-selector"] button',
      'button[aria-haspopup="menu"][aria-label*="model" i]',
      'button[aria-haspopup="menu"][aria-label*="tryb" i]',
      'button[aria-haspopup="listbox"]'
    ];

    let rawLabel = '';
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
        if (txt && txt.length > 0 && txt.length <= 48) {
          rawLabel = txt;
          break;
        }
      }
    }

    if (!rawLabel) {
      const candidateBtns = document.querySelectorAll(
        'header button, top-bar-actions button, [class*="top-bar"] button, [class*="input-area"] button, rich-textarea ~ * button'
      );
      for (const btn of candidateBtns) {
        const txt = (btn.innerText || '').trim().replace(/\s+/g, ' ');
        if (
          /\b(hydrogen|automatyczny|auto|automatic|pro|thinking|flash|myślący|myslacy|szybki|deep research|2\.0|2\.5|3\.0)\b/i.test(txt) &&
          txt.length <= 48
        ) {
          rawLabel = txt;
          break;
        }
      }
    }

    const activeToolChip = document.querySelector(
      '[data-test-id*="tool-chip"], .toolbox-drawer-button[aria-pressed="true"], button[aria-pressed="true"][aria-label*="Deep Research" i]'
    );
    const activeToolText = activeToolChip ? (activeToolChip.innerText || activeToolChip.getAttribute('aria-label') || '') : '';

    const combined = `${rawLabel} ${activeToolText}`.toLowerCase();

    let category = state.lastDetectedCategory || 'pro';
    const isProPattern = /\b(hydrogen|pro|thinking|myślący|myslacy|deep research|reasoning)\b/i.test(combined);
    const isAutoOrFlashPattern = /\b(automatyczny|auto|automatic|flash|szybki|fast|lite)\b/i.test(combined);

    if (isAutoOrFlashPattern && !isProPattern) {
      category = 'flash';
    } else if (isProPattern) {
      category = 'pro';
    }

    const cleanedRaw = rawLabel
      ? rawLabel.replace(/^(model|tryb|wybierz model|wybierz tryb)\s*:?\s*/i, '').trim()
      : '';

    const displayLabel = cleanedRaw
      ? cleanedRaw
      : category === 'flash'
      ? 'Automatyczny'
      : 'Hydrogen';

    const prevCat = state.lastDetectedCategory;
    const prevLbl = state.lastDetectedLabel;
    state.lastDetectedLabel = displayLabel;
    state.lastDetectedCategory = category;

    if (prevCat !== category || prevLbl !== displayLabel) {
      saveState();
    }

    return {
      category,
      label: displayLabel
    };
  }

  /**
   * Parsuje godzinę lub czas względny z komunikatu blokady Google (np. "do 18:30", "until 6:30 PM", "za 2 godz. 15 min").
   */
  function parseResetTimestampFromText(text) {
    const now = new Date();

    // 1. Format "za X godz. Y min" / "in X hours Y minutes"
    const relMatch = text.match(/(?:za|in)\s+(?:(\d+)\s*(?:godz\.?|h|hours?))?\s*(?:(\d+)\s*(?:min\.?|m|minutes?))?/i);
    if (relMatch && (relMatch[1] || relMatch[2])) {
      const addH = parseInt(relMatch[1] || '0', 10);
      const addM = parseInt(relMatch[2] || '0', 10);
      if (addH > 0 || addM > 0) {
        return now.getTime() + (addH * 60 + addM) * 60 * 1000;
      }
    }

    // 2. Format "do 18:30" / "o 18:30" / "until 18:30" / "until 6:30 PM"
    const timeMatch = text.match(/(?:do|o|until|at)\s+(\d{1,2})[:.](\d{2})\s*(am|pm)?/i);
    if (timeMatch) {
      let hours = parseInt(timeMatch[1], 10);
      const minutes = parseInt(timeMatch[2], 10);
      const meridiem = (timeMatch[3] || '').toLowerCase();

      if (meridiem === 'pm' && hours < 12) hours += 12;
      if (meridiem === 'am' && hours === 12) hours = 0;

      if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59) {
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
        if (target.getTime() <= now.getTime()) {
          target.setDate(target.getDate() + 1);
        }
        return target.getTime();
      }
    }

    return null;
  }

  /**
   * Skanuje banery ostrzegawcze i komunikaty systemowe Gemini pod kątem osiągnięcia limitu zapytań.
   */
  function scanForRateLimitBanners() {
    const now = Date.now();
    if (now - lastLockToastAt < 8000) return;

    const bannerSelectors = [
      '[role="alert"]',
      '[role="status"]',
      '.mat-mdc-snack-bar-container',
      '[class*="rate-limit"]',
      '[class*="quota"]',
      '[class*="warning-banner"]',
      '[class*="error-banner"]',
      'message-set-error',
      '[data-test-id*="error"]'
    ];

    const candidates = document.querySelectorAll(bannerSelectors.join(', '));
    const limitRegex = /(osiągnięto limit|przekroczono limit|wykorzystano limit|limit wiadomości|limit zapytań|spróbuj ponownie|wróć później|you['’]?ve reached|reached your limit|message limit|usage limit|try again later|rate limit)/i;

    for (const el of candidates) {
      if (!el.offsetParent && el.getAttribute('role') !== 'alert') continue;
      const txt = (el.innerText || '').trim().replace(/\s+/g, ' ');
      if (!txt || txt.length < 15 || txt.length > 420) continue;

      if (limitRegex.test(txt)) {
        const { category } = detectModelInfo();
        const targetCat = /\b(hydrogen|pro|thinking)\b/i.test(txt)
          ? 'pro'
          : /\b(automatyczny|flash)\b/i.test(txt)
          ? 'flash'
          : category;

        const bucket = state[targetCat];
        const parsedReset = parseResetTimestampFromText(txt);
        const lockEnd = parsedReset || bucket.windowEndsAt || now + state.windowHours * 3600 * 1000;

        const alreadyLocked = bucket.lockedUntil && Math.abs(bucket.lockedUntil - lockEnd) < 60000;
        if (!alreadyLocked) {
          bucket.windowUsed = Math.max(bucket.windowUsed, bucket.windowLimit);
          bucket.windowEndsAt = lockEnd;
          bucket.lockedUntil = lockEnd;
          bucket.lockReason = txt.slice(0, 110);
          lastLockToastAt = now;
          saveState();
          render(targetCat);
        }
        break;
      }
    }
  }

  function recordPrompt(source = 'auto', textHint = '') {
    const now = Date.now();
    const cleanHint = (textHint || '').trim().slice(0, 120);

    if (source === 'auto') {
      if (now - lastCountedAt < 1200) return;
      if (cleanHint && cleanHint === lastPromptFingerprint && now - lastCountedAt < 4000) return;
    }

    lastCountedAt = now;
    if (cleanHint) lastPromptFingerprint = cleanHint;

    reconcileTimers(false);
    const { category } = detectModelInfo();
    const bucket = state[category];

    if (!bucket.windowEndsAt) {
      bucket.windowEndsAt = now + state.windowHours * 3600 * 1000;
    }

    bucket.windowUsed += 1;
    bucket.dailyUsed += 1;

    if (category === 'pro') state.totalProAllTime += 1;
    else state.totalFlashAllTime += 1;

    saveState();
    render(category);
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

    if (delta < 0 && bucket.windowUsed < bucket.windowLimit) {
      bucket.lockedUntil = null;
      bucket.lockReason = '';
    }

    if (delta > 0) {
      if (category === 'pro') state.totalProAllTime += delta;
      else state.totalFlashAllTime += delta;
    }

    saveState();
    render(delta > 0 ? category : null);
  }

  function resetWindow(category) {
    if (!state[category]) return;
    state[category].windowUsed = 0;
    state[category].windowEndsAt = null;
    state[category].lockedUntil = null;
    state[category].lockReason = '';
    saveState();
    render(null);
  }

  function getPromptInputText() {
    const editor = document.querySelector(
      'rich-textarea div[contenteditable="true"], div.ql-editor[contenteditable="true"], textarea[aria-label]'
    );
    if (!editor) return '';
    return (editor.innerText || editor.value || '').trim();
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) {
        return;
      }
      const target = e.target;
      if (!target) return;
      const isEditor =
        target.matches?.('div[contenteditable="true"], textarea') ||
        target.closest?.('rich-textarea, .text-input-field, [class*="input-area"]');

      if (isEditor) {
        const text = getPromptInputText();
        if (text.length > 0) {
          recordPrompt('auto', text);
        }
      }
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      const btn = e.target?.closest?.('button');
      if (!btn || btn.disabled) return;

      const label = (
        (btn.getAttribute('aria-label') || '') +
        ' ' +
        (btn.getAttribute('data-test-id') || '') +
        ' ' +
        (btn.className || '')
      ).toLowerCase();

      const hasSendIcon = btn.querySelector(
        'mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="send"], svg'
      );

      const isSendButton =
        label.includes('send') ||
        label.includes('wyślij') ||
        label.includes('wyslij') ||
        (hasSendIcon && btn.closest('rich-textarea, .input-area-container, [class*="input-area"]'));

      if (isSendButton) {
        const text = getPromptInputText();
        if (text.length > 0) {
          recordPrompt('auto', text);
        }
      }
    },
    true
  );

  const seenUserNodes = new WeakSet();
  const observer = new MutationObserver((mutations) => {
    let domChanged = false;
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        domChanged = true;
        const userEl = node.matches?.('user-query, [data-test-id="user-query"]')
          ? node
          : node.querySelector?.('user-query, [data-test-id="user-query"]');

        if (userEl && !seenUserNodes.has(userEl)) {
          seenUserNodes.add(userEl);
          const txt = (userEl.innerText || '').trim();
          if (txt.length > 0) {
            recordPrompt('auto', txt);
          }
        }
      }
    }
    if (domChanged) {
      scanForRateLimitBanners();
    }
  });

  const host = document.createElement('div');
  host.id = 'gemini-ai-plus-hud-host';
  host.style.cssText = 'position: fixed; z-index: 2147483647; bottom: 20px; right: 20px; font-family: system-ui, -apple-system, sans-serif;';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
        color: #e3e3e3;
      }
      * {
        box-sizing: border-box;
      }
      .card {
        width: 320px;
        background: rgba(22, 24, 29, 0.95);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(138, 180, 248, 0.24);
        border-radius: 16px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
        padding: 12px 14px;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
        user-select: none;
      }
      .card.pulse-pro {
        border-color: #a8c7fa;
        box-shadow: 0 0 0 3px rgba(168, 199, 250, 0.28), 0 12px 32px rgba(0, 0, 0, 0.48);
      }
      .card.pulse-flash {
        border-color: #81c995;
        box-shadow: 0 0 0 3px rgba(129, 201, 149, 0.28), 0 12px 32px rgba(0, 0, 0, 0.48);
      }
      .card.collapsed {
        width: auto;
        padding: 8px 12px;
        border-radius: 999px;
        cursor: pointer;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 10px;
      }
      .collapsed .header {
        margin-bottom: 0;
      }
      .title-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .title {
        font-size: 12px;
        font-weight: 600;
        color: #f1f3f4;
        white-space: nowrap;
      }
      .badge {
        font-size: 10px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 6px;
        max-width: 132px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .badge.pro {
        background: rgba(168, 199, 250, 0.16);
        color: #a8c7fa;
        border: 1px solid rgba(168, 199, 250, 0.28);
      }
      .badge.flash {
        background: rgba(129, 201, 149, 0.16);
        color: #81c995;
        border: 1px solid rgba(129, 201, 149, 0.28);
      }
      .icon-btn {
        background: transparent;
        border: none;
        color: #9aa0a6;
        cursor: pointer;
        padding: 2px 5px;
        border-radius: 6px;
        font-size: 13px;
        line-height: 1;
      }
      .icon-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
      }
      .model-box {
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 12px;
        padding: 9px 10px;
        margin-bottom: 8px;
        transition: border-color 0.2s, background 0.2s;
      }
      .model-box.active-pro {
        border-color: rgba(168, 199, 250, 0.38);
        background: rgba(168, 199, 250, 0.05);
      }
      .model-box.active-flash {
        border-color: rgba(129, 201, 149, 0.38);
        background: rgba(129, 201, 149, 0.05);
      }
      .model-box.locked {
        border-color: rgba(242, 139, 130, 0.55);
        background: rgba(234, 67, 53, 0.09);
      }
      .box-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 6px;
      }
      .box-name {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        color: #f1f3f4;
      }
      .lock-pill {
        font-size: 9px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 4px;
        background: rgba(234, 67, 53, 0.25);
        color: #f28b82;
        border: 1px solid rgba(242, 139, 130, 0.4);
        display: none;
      }
      .locked .lock-pill {
        display: inline-block;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
      }
      .dot.pro { background: #a8c7fa; box-shadow: 0 0 6px #a8c7fa; }
      .dot.flash { background: #81c995; box-shadow: 0 0 6px #81c995; }
      .dot.idle { background: #5f6368; box-shadow: none; }
      .dot.locked { background: #f28b82; box-shadow: 0 0 6px #ea4335; }
      .timer {
        font-size: 11px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #9aa0a6;
      }
      .timer.running-pro { color: #a8c7fa; }
      .timer.running-flash { color: #81c995; }
      .timer.running-lock { color: #f28b82; font-weight: 600; }
      .stats-row {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 8px;
      }
      .val-main {
        font-size: 14px;
        font-weight: 700;
        color: #ffffff;
        font-variant-numeric: tabular-nums;
      }
      .val-sub {
        font-size: 10px;
        color: #9aa0a6;
        font-variant-numeric: tabular-nums;
      }
      .bar-bg {
        width: 100%;
        height: 4px;
        background: rgba(255, 255, 255, 0.09);
        border-radius: 99px;
        overflow: hidden;
        margin-top: 6px;
      }
      .bar-fill {
        height: 100%;
        border-radius: 99px;
        transition: width 0.25s ease;
      }
      .bar-fill.pro { background: linear-gradient(90deg, #4285f4, #a8c7fa); }
      .bar-fill.flash { background: linear-gradient(90deg, #34a853, #81c995); }
      .bar-fill.warn { background: linear-gradient(90deg, #f9ab00, #fdd663); }
      .bar-fill.danger { background: linear-gradient(90deg, #ea4335, #f28b82); }
      .mini-actions {
        display: flex;
        gap: 4px;
        margin-top: 7px;
      }
      .btn-xs {
        flex: 1;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.07);
        color: #dadce0;
        border-radius: 6px;
        padding: 3px 6px;
        font-size: 10px;
        cursor: pointer;
      }
      .btn-xs:hover {
        background: rgba(255, 255, 255, 0.13);
        color: #fff;
      }
      /* Pasek długości bieżącego wątku / kontekstu */
      .context-box {
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 10px;
        padding: 7px 10px;
        margin-bottom: 8px;
      }
      .context-top {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 10px;
        color: #9aa0a6;
        margin-bottom: 4px;
      }
      .context-weight {
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 9.5px;
      }
      .context-weight.low { background: rgba(129, 201, 149, 0.14); color: #81c995; }
      .context-weight.mid { background: rgba(253, 214, 99, 0.16); color: #fdd663; }
      .context-weight.high { background: rgba(242, 139, 130, 0.18); color: #f28b82; }
      .context-hint {
        font-size: 9.5px;
        color: #9aa0a6;
        margin-top: 4px;
        display: flex;
        justify-content: space-between;
      }
      .footer-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 10px;
        color: #9aa0a6;
        padding: 2px 2px 0;
      }
      .settings {
        display: none;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 10px;
        color: #9aa0a6;
      }
      .settings.open {
        display: block;
      }
      .settings-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
        margin-top: 5px;
      }
      .field label {
        display: block;
        font-size: 9.5px;
        margin-bottom: 2px;
      }
      .field input {
        width: 100%;
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(255, 255, 255, 0.15);
        color: #fff;
        border-radius: 6px;
        padding: 3px 6px;
        font-size: 11px;
      }
      .mini-summary {
        display: none;
        align-items: center;
        gap: 8px;
        font-size: 11.5px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .collapsed .body { display: none; }
      .collapsed .mini-summary { display: flex; }
      .collapsed .full-header-items { display: none; }
    </style>

    <div class="card" id="card">
      <div class="header">
        <div class="title-wrap full-header-items">
          <span class="title">AI Plus</span>
          <span class="badge pro" id="model-badge">Hydrogen</span>
        </div>

        <div class="mini-summary" id="mini-summary">
          <span class="dot pro" id="mini-dot"></span>
          <span id="mini-text">Hydrogen: 0/50 · Auto: 0/200</span>
        </div>

        <div class="full-header-items" style="display:flex; gap:2px;">
          <button class="icon-btn" id="toggle-settings" title="Ustawienia limitów">⚙</button>
          <button class="icon-btn" id="toggle-collapse" title="Zwiń widżet">—</button>
        </div>
      </div>

      <div class="body">
        <div class="model-box" id="box-pro">
          <div class="box-head">
            <span class="box-name">
              <span class="dot pro" id="dot-pro"></span>
              <span>Hydrogen</span>
              <span class="lock-pill" id="lock-pill-pro">LIMIT</span>
            </span>
            <span class="timer" id="pro-timer">Okno gotowe</span>
          </div>
          <div class="stats-row">
            <span class="val-main" id="pro-win-val">0 / 50</span>
            <span class="val-sub" id="pro-day-val">Dzień: 0 / 100</span>
          </div>
          <div class="bar-bg"><div class="bar-fill pro" id="pro-bar" style="width:0%"></div></div>
          <div class="mini-actions">
            <button class="btn-xs" data-cat="pro" data-act="minus">-1</button>
            <button class="btn-xs" data-cat="pro" data-act="plus">+1 Hydrogen</button>
            <button class="btn-xs" data-cat="pro" data-act="reset">Reset okna</button>
          </div>
        </div>

        <div class="model-box" id="box-flash">
          <div class="box-head">
            <span class="box-name">
              <span class="dot flash" id="dot-flash"></span>
              <span>Automatyczny</span>
              <span class="lock-pill" id="lock-pill-flash">LIMIT</span>
            </span>
            <span class="timer" id="flash-timer">Okno gotowe</span>
          </div>
          <div class="stats-row">
            <span class="val-main" id="flash-win-val">0 / 200</span>
            <span class="val-sub" id="flash-day-val">Dzień: 0 / 500</span>
          </div>
          <div class="bar-bg"><div class="bar-fill flash" id="flash-bar" style="width:0%"></div></div>
          <div class="mini-actions">
            <button class="btn-xs" data-cat="flash" data-act="minus">-1</button>
            <button class="btn-xs" data-cat="flash" data-act="plus">+1 Auto</button>
            <button class="btn-xs" data-cat="flash" data-act="reset">Reset okna</button>
          </div>
        </div>

        <div class="context-box" id="context-box">
          <div class="context-top">
            <span id="context-title">Wątek: 0 tur (~0 tok.)</span>
            <span class="context-weight low" id="context-weight">Koszt 1.0x</span>
          </div>
          <div class="bar-bg" style="margin-top:0;"><div class="bar-fill flash" id="context-bar" style="width:0%"></div></div>
          <div class="context-hint">
            <span id="context-advice">Krótki kontekst — niskie zużycie</span>
            <span id="context-pct">0%</span>
          </div>
        </div>

        <div class="footer-bar">
          <span id="window-info">Okno: 5h</span>
          <span id="midnight-info">Reset dnia za 00:00:00</span>
        </div>

        <div class="settings" id="settings-panel">
          <div class="field">
            <label>Długość okna (godziny)</label>
            <input type="number" id="inp-hours" min="1" max="24" value="5" />
          </div>
          <div class="settings-grid">
            <div class="field">
              <label>Hydrogen — okno</label>
              <input type="number" id="inp-pro-win" min="1" max="5000" value="50" />
            </div>
            <div class="field">
              <label>Hydrogen — dzień</label>
              <input type="number" id="inp-pro-day" min="1" max="10000" value="100" />
            </div>
            <div class="field">
              <label>Automatyczny — okno</label>
              <input type="number" id="inp-flash-win" min="1" max="10000" value="200" />
            </div>
            <div class="field">
              <label>Automatyczny — dzień</label>
              <input type="number" id="inp-flash-day" min="1" max="50000" value="500" />
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const $ = (id) => shadow.getElementById(id);

  function updateBar(barEl, pct, baseClass) {
    barEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    barEl.className = `bar-fill ${baseClass}`;
    if (pct >= 90) barEl.classList.add('danger');
    else if (pct >= 70) barEl.classList.add('warn');
  }

  function render(pulseCategory = null) {
    reconcileTimers(true);
    const now = Date.now();
    const detected = detectModelInfo();
    const ctx = analyzeThreadContext();

    const card = $('card');
    card.classList.toggle('collapsed', !!state.collapsed);

    if (pulseCategory === 'pro' || pulseCategory === 'flash') {
      card.classList.remove('pulse-pro', 'pulse-flash');
      void card.offsetWidth;
      card.classList.add(`pulse-${pulseCategory}`);
      setTimeout(() => card.classList.remove('pulse-pro', 'pulse-flash'), 650);
    }

    const badge = $('model-badge');
    badge.textContent = detected.label;
    badge.className = `badge ${detected.category}`;

    // Render PRO (Hydrogen)
    const proLocked = !!(state.pro.lockedUntil && state.pro.lockedUntil > now);
    const proActive = !!state.pro.windowEndsAt;
    const boxPro = $('box-pro');
    boxPro.classList.toggle('active-pro', detected.category === 'pro' && !proLocked);
    boxPro.classList.toggle('locked', proLocked);

    const dotPro = $('dot-pro');
    dotPro.className = `dot ${proLocked ? 'locked' : proActive ? 'pro' : 'idle'}`;

    const proTimerEl = $('pro-timer');
    if (proLocked) {
      proTimerEl.textContent = `Odblok. za ${formatDuration(state.pro.lockedUntil - now)}`;
      proTimerEl.className = 'timer running-lock';
    } else if (proActive) {
      proTimerEl.textContent = formatDuration(Math.max(0, state.pro.windowEndsAt - now));
      proTimerEl.className = 'timer running-pro';
    } else {
      proTimerEl.textContent = 'Okno gotowe';
      proTimerEl.className = 'timer';
    }

    $('pro-win-val').textContent = `${state.pro.windowUsed} / ${state.pro.windowLimit}`;
    $('pro-day-val').textContent = `Dzień: ${state.pro.dailyUsed} / ${state.pro.dailyLimit}`;
    updateBar($('pro-bar'), (state.pro.windowUsed / Math.max(1, state.pro.windowLimit)) * 100, 'pro');

    // Render FLASH (Automatyczny)
    const flashLocked = !!(state.flash.lockedUntil && state.flash.lockedUntil > now);
    const flashActive = !!state.flash.windowEndsAt;
    const boxFlash = $('box-flash');
    boxFlash.classList.toggle('active-flash', detected.category === 'flash' && !flashLocked);
    boxFlash.classList.toggle('locked', flashLocked);

    const dotFlash = $('dot-flash');
    dotFlash.className = `dot ${flashLocked ? 'locked' : flashActive ? 'flash' : 'idle'}`;

    const flashTimerEl = $('flash-timer');
    if (flashLocked) {
      flashTimerEl.textContent = `Odblok. za ${formatDuration(state.flash.lockedUntil - now)}`;
      flashTimerEl.className = 'timer running-lock';
    } else if (flashActive) {
      flashTimerEl.textContent = formatDuration(Math.max(0, state.flash.windowEndsAt - now));
      flashTimerEl.className = 'timer running-flash';
    } else {
      flashTimerEl.textContent = 'Okno gotowe';
      flashTimerEl.className = 'timer';
    }

    $('flash-win-val').textContent = `${state.flash.windowUsed} / ${state.flash.windowLimit}`;
    $('flash-day-val').textContent = `Dzień: ${state.flash.dailyUsed} / ${state.flash.dailyLimit}`;
    updateBar($('flash-bar'), (state.flash.windowUsed / Math.max(1, state.flash.windowLimit)) * 100, 'flash');

    // Render paska długości wątku
    $('context-title').textContent = `Wątek: ${ctx.turns} ${ctx.turns === 1 ? 'tura' : ctx.turns >= 2 && ctx.turns <= 4 ? 'tury' : 'tur'} (~${ctx.estTokens.toLocaleString('pl-PL')} tok.)`;
    const weightEl = $('context-weight');
    weightEl.textContent = `Koszt ${ctx.weight.toFixed(1)}x`;
    weightEl.className = `context-weight ${ctx.level}`;
    $('context-pct').textContent = `${ctx.pct}%`;
    $('context-advice').textContent =
      ctx.level === 'high'
        ? 'Długi wątek — rozważ nowy czat'
        : ctx.level === 'mid'
        ? 'Średni kontekst — rośnie zużycie'
        : 'Krótki kontekst — niskie zużycie';
    updateBar($('context-bar'), ctx.pct, 'flash');

    // Stopka i widok zwinięty
    $('window-info').textContent = `Okno: ${state.windowHours}h`;
    $('midnight-info').textContent = `Reset dnia za ${formatDuration(getMsUntilMidnight())}`;

    const activeLocked = detected.category === 'pro' ? proLocked : flashLocked;
    $('mini-dot').className = `dot ${activeLocked ? 'locked' : detected.category}`;
    $('mini-text').textContent = `H ${state.pro.windowUsed}/${state.pro.windowLimit} · A ${state.flash.windowUsed}/${state.flash.windowLimit} · ${ctx.weight.toFixed(1)}x`;
  }

  $('toggle-collapse').addEventListener('click', (e) => {
    e.stopPropagation();
    state.collapsed = true;
    saveState();
    render(null);
  });

  $('mini-summary').addEventListener('click', () => {
    state.collapsed = false;
    saveState();
    render(null);
  });

  $('toggle-settings').addEventListener('click', () => {
    const panel = $('settings-panel');
    panel.classList.toggle('open');
    $('inp-hours').value = state.windowHours;
    $('inp-pro-win').value = state.pro.windowLimit;
    $('inp-pro-day').value = state.pro.dailyLimit;
    $('inp-flash-win').value = state.flash.windowLimit;
    $('inp-flash-day').value = state.flash.dailyLimit;
  });

  shadow.querySelectorAll('.btn-xs').forEach((btn) => {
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
      render(null);
    });
  });

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[STORAGE_KEY]?.newValue) {
        state = mergeState(changes[STORAGE_KEY].newValue);
        render(null);
      }
    });
  }

  loadState(() => {
    scanForRateLimitBanners();
    render(null);
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
    setInterval(() => {
      scanForRateLimitBanners();
      render(null);
    }, 1000);
  });
})();
