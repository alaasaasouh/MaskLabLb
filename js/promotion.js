/* Entry offers, with a short return-visit cooldown and no repeated interruptions. */
(function (root) {
  'use strict';
  function create(options, browser = root) {
    const { enabled, campaignId, canShowAutomatically = () => true, onShow } = options;
    const validDuration = (value, fallback) => Number.isFinite(value) && value >= 0 ? value : fallback;
    const delayMs = validDuration(options.delayMs, 0);
    const cooldownMs = validDuration(options.cooldownMs, 30 * 60 * 1000);
    const key = `masklab-promotion-${campaignId}-entry-v2`;
    const suppressionKey = `${key}-suppressed`;
    if (!enabled) return { open: () => false, dismiss: () => false, suppress() {}, destroy() {} };

    const document = browser.document;
    const now = () => browser.Date.now();
    const read = (storage, name) => {
      try { return browser[storage].getItem(name); } catch { return null; }
    };
    const write = (storage, name, value) => {
      try { browser[storage].setItem(name, value); } catch { /* In-memory state still protects this visit. */ }
    };
    let destroyed = false;
    let timer = null;
    let showing = false;
    function recent(storage, name, field) {
      try {
        const timestamp = JSON.parse(read(storage, name))?.[field];
        const current = now();
        return typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp >= 0 && timestamp <= current && current - timestamp < cooldownMs;
      } catch { return false; }
    }
    function inCooldown() {
      return recent('localStorage', key, 'shownAt') || recent('sessionStorage', key, 'shownAt') || recent('sessionStorage', suppressionKey, 'suppressedAt');
    }
    // An existing cooldown rules out this page. Only a later load may show again.
    let automaticStopped = inCooldown();
    function stopTimer() {
      if (timer !== null) browser.clearTimeout(timer);
      timer = null;
    }
    function schedule(delay = delayMs) {
      stopTimer();
      if (destroyed || automaticStopped || document.hidden) return;
      // Asynchronous even at zero, so the page can finish setting up its dialogs.
      timer = browser.setTimeout(tryAutomatically, delay);
    }
    function recordExposure() {
      automaticStopped = true;
      stopTimer();
      const record = JSON.stringify({ shownAt: now() });
      write('sessionStorage', key, record);
      write('localStorage', key, record);
    }
    function open(trigger) {
      if (destroyed || onShow(trigger) !== true) return false;
      showing = true;
      recordExposure();
      return true;
    }
    function dismiss() {
      if (destroyed || !showing) return false;
      showing = false;
      recordExposure();
      return true;
    }
    function tryAutomatically() {
      timer = null;
      if (destroyed || automaticStopped || document.hidden) return;
      // Another tab may have shown the same offer since this page was created.
      if (inCooldown()) { automaticStopped = true; return; }
      // The shop owns the decision about dialogs, forms, saved bags and checkout.
      if (!canShowAutomatically() || !open()) schedule(500);
    }
    function visibilityChanged() {
      schedule();
    }
    function suppress() {
      automaticStopped = true;
      stopTimer();
      write('sessionStorage', suppressionKey, JSON.stringify({ suppressedAt: now() }));
    }
    document.addEventListener('visibilitychange', visibilityChanged);
    function destroy() {
      destroyed = true;
      stopTimer();
      document.removeEventListener('visibilitychange', visibilityChanged);
    }
    schedule();
    return { open, dismiss, suppress, destroy };
  }
  const api = { create };
  root.MasklabPromotion = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
