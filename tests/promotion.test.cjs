const assert = require('node:assert/strict');
const { create } = require('../js/promotion.js');
const COOLDOWN = 30 * 60 * 1000;
const KEY = 'masklab-promotion-black-november-2026-entry-v2';
const SUPPRESSION_KEY = `${KEY}-suppressed`;
const START = 1800000000000;

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) };
}
function environment({ localStorage = storage(), sessionStorage = storage(), hidden = false, current = START } = {}) {
  let sequence = 0;
  const timers = new Map();
  const listeners = new Map();
  const document = {
    hidden,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); }
  };
  const browser = {
    document, localStorage, sessionStorage,
    Date: { now: () => current },
    setTimeout(callback, delay) { const id = ++sequence; timers.set(id, { callback, at: current + delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  return {
    browser,
    now: () => current,
    emit: type => [...(listeners.get(type) || [])].forEach(listener => listener()),
    hidden(value) { document.hidden = value; this.emit('visibilitychange'); },
    tick(ms) {
      const end = current + ms;
      let iterations = 0;
      while (true) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        assert.ok(++iterations < 10000, 'No runaway scheduling');
        current = next[1].at;
        timers.delete(next[0]);
        next[1].callback();
      }
      current = end;
    },
    pending: () => timers.size,
    listenerCount: () => [...listeners.values()].reduce((count, values) => count + values.size, 0)
  };
}
function setup(env = environment(), options = {}) {
  const calls = [];
  const popup = create({ enabled: true, campaignId: 'black-november-2026', onShow: trigger => { calls.push(trigger); return true; }, ...options }, env.browser);
  return { env, popup, calls };
}
const shownRecord = timestamp => JSON.stringify({ shownAt: timestamp });
const suppressedRecord = timestamp => JSON.stringify({ suppressedAt: timestamp });

// Entry opens on the next task, after the caller finishes setting up its page.
{
  const { env, popup, calls } = setup();
  assert.equal(calls.length, 0, 'create never invokes the dialog synchronously');
  assert.equal(popup.dismiss(), false, 'Closing an offer that was never shown changes no storage');
  env.tick(0); assert.deepEqual(calls, [undefined]);
  assert.equal(env.browser.localStorage.getItem(KEY), shownRecord(env.now()));
  assert.equal(env.browser.sessionStorage.getItem(KEY), shownRecord(env.now()));
  assert.equal(popup.dismiss(), true); assert.equal(popup.dismiss(), false);
  env.tick(COOLDOWN + 1000); env.emit('scroll'); env.emit('pointerdown'); env.emit('keydown');
  env.hidden(true); env.hidden(false); env.tick(1000);
  assert.equal(calls.length, 1, 'X/Keep browsing never cause a same-page return');
  assert.equal(env.pending(), 0);
}

// A later page load, rather than a timer on this page, earns a return offer.
{
  const first = setup(); first.env.tick(0); first.popup.dismiss();
  const reload = setup(environment({ localStorage: first.env.browser.localStorage, sessionStorage: first.env.browser.sessionStorage, current: START + 1000 }));
  reload.env.tick(COOLDOWN + 1000); reload.env.hidden(true); reload.env.hidden(false); reload.env.tick(0);
  assert.equal(reload.calls.length, 0, 'A cooldown-blocked document stays quiet');
  const laterLoad = setup(environment({ localStorage: first.env.browser.localStorage, sessionStorage: first.env.browser.sessionStorage, current: START + COOLDOWN }));
  laterLoad.env.tick(0); assert.equal(laterLoad.calls.length, 1, 'A fresh load after 30 minutes opens again');
}

// The actual close anchors the cooldown even when an offer stayed open awhile.
{
  const first = setup(); first.env.tick(0); first.env.tick(COOLDOWN + 1000);
  assert.equal(first.popup.dismiss(), true);
  const closedAt = first.env.now();
  assert.equal(first.env.browser.localStorage.getItem(KEY), shownRecord(closedAt));
  assert.equal(first.env.browser.sessionStorage.getItem(KEY), shownRecord(closedAt));
  const storageOptions = { localStorage: first.env.browser.localStorage, sessionStorage: first.env.browser.sessionStorage };
  const quickReturn = setup(environment({ ...storageOptions, current: closedAt + COOLDOWN - 1 }));
  quickReturn.env.tick(0); assert.equal(quickReturn.calls.length, 0);
  const laterReturn = setup(environment({ ...storageOptions, current: closedAt + COOLDOWN }));
  laterReturn.env.tick(0); assert.equal(laterReturn.calls.length, 1);
}

// Both browser-level and session-only exposure records prevent quick reloads.
for (const store of ['localStorage', 'sessionStorage']) {
  const env = environment({ [store]: storage({ [KEY]: shownRecord(START - 1000) }) });
  const { popup, calls } = setup(env);
  env.tick(0); assert.equal(calls.length, 0, `${store} preserves the cooldown`);
  assert.equal(popup.open('announcement'), true, 'Manual reopening bypasses the cooldown');
  assert.deepEqual(calls, ['announcement']);
  assert.equal(env.browser.localStorage.getItem(KEY), shownRecord(env.now()));
  assert.equal(env.browser.sessionStorage.getItem(KEY), shownRecord(env.now()));
}

// Hidden entry waits for a visible page, without the old browsing/quiet delay.
{
  const { env, calls } = setup(environment({ hidden: true }));
  env.tick(60000); assert.equal(calls.length, 0); assert.equal(env.pending(), 0);
  env.hidden(false); assert.equal(calls.length, 0);
  env.tick(0); assert.equal(calls.length, 1);
}
{
  const { env, calls } = setup();
  env.hidden(true); env.tick(1000); assert.equal(calls.length, 0);
  env.hidden(false); env.tick(0); assert.equal(calls.length, 1);
}

// The caller can defer entry for an open dialog or an active editable field.
{
  const blockers = new Set(['dialog', 'editable']);
  const { env, calls } = setup(environment(), { canShowAutomatically: () => blockers.size === 0 });
  env.tick(0); assert.equal(calls.length, 0);
  blockers.delete('dialog'); env.tick(500); assert.equal(calls.length, 0);
  blockers.delete('editable'); env.tick(499); assert.equal(calls.length, 0);
  env.tick(1); assert.equal(calls.length, 1);
}
{
  let succeeds = false;
  const env = environment();
  const { popup } = setup(env, { onShow: () => succeeds });
  assert.equal(popup.open('announcement'), false); assert.equal(popup.dismiss(), false);
  env.tick(0);
  assert.equal(env.browser.localStorage.getItem(KEY), null);
  assert.equal(env.browser.sessionStorage.getItem(KEY), null);
  succeeds = true; env.tick(500);
  assert.equal(env.browser.sessionStorage.getItem(KEY), shownRecord(env.now()));
}

// Shopping stops this page immediately and expires only for a later load.
{
  const { env, popup, calls } = setup();
  popup.suppress(); env.tick(0); assert.equal(calls.length, 0);
  assert.equal(env.browser.sessionStorage.getItem(SUPPRESSION_KEY), suppressedRecord(START));
  assert.equal(env.browser.localStorage.getItem(KEY), null, 'Shopping does not invent an exposure');
  const reload = setup(environment({ sessionStorage: env.browser.sessionStorage, current: START + 1000 }));
  reload.env.tick(COOLDOWN); assert.equal(reload.calls.length, 0);
  const later = setup(environment({ sessionStorage: env.browser.sessionStorage, current: START + COOLDOWN }));
  later.env.tick(0); assert.equal(later.calls.length, 1);
  assert.equal(popup.open('offer-tab'), true, 'Manual offers remain available during shopping');
  assert.deepEqual(calls, ['offer-tab']);
}

// An exposure in another tab wins even when both tabs were initially eligible.
{
  const sharedStorage = storage();
  const first = setup(environment({ localStorage: sharedStorage }));
  const second = setup(environment({ localStorage: sharedStorage }));
  first.env.tick(0); second.env.tick(0);
  assert.equal(first.calls.length, 1); assert.equal(second.calls.length, 0);
  second.env.tick(COOLDOWN); second.env.hidden(true); second.env.hidden(false); second.env.tick(0);
  assert.equal(second.calls.length, 0, 'Cross-tab cooldown does not become a surprise delayed popup');
  assert.equal(second.popup.open('offer-tab'), true);
}

// Old seven-day records and string session markers belong to the retired policy.
{
  const oldKey = 'masklab-promotion-black-november-2026';
  const { env, calls } = setup(environment({ localStorage: storage({ [oldKey]: shownRecord(START) }), sessionStorage: storage({ [oldKey]: 'seen', [`${oldKey}-suppressed`]: 'yes' }) }));
  env.tick(0); assert.equal(calls.length, 1);
}
for (const value of ['bad json', 'null', '{}', '"seen"', '"yes"', '{"shownAt":"yesterday"}', '{"shownAt":1e400}', '{"shownAt":-5}', '{"shownAt":9999999999999999}']) {
  const { env, calls } = setup(environment({ localStorage: storage({ [KEY]: value }), sessionStorage: storage({ [KEY]: value, [SUPPRESSION_KEY]: value }) }));
  env.tick(0); assert.equal(calls.length, 1, value);
}
for (const timestamp of [-5, START + 1, Infinity]) {
  const { env, calls } = setup(environment({ sessionStorage: storage({ [SUPPRESSION_KEY]: suppressedRecord(timestamp) }) }));
  env.tick(0); assert.equal(calls.length, 1, `Invalid suppression ${timestamp}`);
}

// Session timestamps work as a fallback when shared storage is blocked.
{
  const env = environment();
  Object.defineProperty(env.browser, 'localStorage', { get() { throw new Error('Shared storage blocked'); } });
  const first = setup(env); env.tick(0); assert.equal(first.calls.length, 1);
  const reloadEnv = environment({ sessionStorage: env.browser.sessionStorage, current: START + 1000 });
  Object.defineProperty(reloadEnv.browser, 'localStorage', { get() { throw new Error('Shared storage blocked'); } });
  const reload = setup(reloadEnv); reloadEnv.tick(0); assert.equal(reload.calls.length, 0);
}
{
  const env = environment();
  for (const name of ['sessionStorage', 'localStorage']) Object.defineProperty(env.browser, name, { get() { throw new Error('Storage blocked'); } });
  const { popup, calls } = setup(env);
  env.tick(0); assert.equal(calls.length, 1);
  env.tick(COOLDOWN); env.hidden(true); env.hidden(false); env.tick(0); assert.equal(calls.length, 1);
  assert.equal(popup.dismiss(), true);
  popup.suppress(); assert.equal(popup.open('offer-tab'), true);
}

// Disabled campaigns and disposed pages have neither scheduled nor manual UI.
{
  const { env, popup, calls } = setup(environment(), { enabled: false });
  env.tick(0); assert.equal(popup.open('announcement'), false); assert.equal(popup.dismiss(), false);
  assert.equal(calls.length, 0); assert.equal(env.pending(), 0); assert.equal(env.listenerCount(), 0);
}
{
  const { env, popup, calls } = setup();
  assert.ok(env.listenerCount() > 0);
  popup.destroy(); env.tick(0); env.hidden(true); env.hidden(false); env.tick(0);
  assert.equal(popup.open('announcement'), false); assert.equal(popup.dismiss(), false);
  assert.equal(calls.length, 0); assert.equal(env.pending(), 0); assert.equal(env.listenerCount(), 0);
}
{
  const { env, popup } = setup(); env.tick(0); popup.destroy();
  env.tick(1000); assert.equal(popup.dismiss(), false);
  assert.equal(env.browser.localStorage.getItem(KEY), shownRecord(START), 'Destroy prevents later close writes');
}
console.log('PASS: asynchronous immediate entry; dismissal stays quiet; 30-minute reload/return cap from closing; manual offers; hidden entry; dialog/editable deferral; rejected shows; shopping suppression/expiry; cross-tab cap; retired/malformed records; blocked-storage fallback; disabled/destroyed cleanup.');
