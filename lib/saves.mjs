// The saves still running, which a quit waits for. They are kept on globalThis under a shared symbol, so they outlive a
// reload: a quit, from whichever instance of the extension is current, waits for the saves an earlier one started too.
import { after } from "./long-timer.mjs";

const KEY = Symbol.for("pi-decisions.saves.v1");

/** @returns {Set<Promise<unknown>>} */
function running() {
  const g = /** @type {any} */ (globalThis);
  g[KEY] ??= new Set();
  return g[KEY];
}

/**
 * Keeps a save until it ends, whether or not it worked.
 * @param {Promise<unknown>} saving
 */
export function trackSave(saving) {
  const all = running();
  const kept = saving.catch(() => {});
  all.add(kept);
  kept.finally(() => all.delete(kept));
}

/**
 * Undefined when no save is running, so a quit goes on at once; otherwise a promise that ends when every save has ended,
 * those that start meanwhile included, or when `ms` have passed. A save still running then is left: the next start of
 * its session files the record again (the Desk's recover).
 * @param {number} ms
 * @returns {Promise<void> | undefined}
 */
export function savesEnded(ms) {
  const all = running();
  if (all.size === 0) return undefined;
  let callOff = () => {};
  let over = false;
  const limit = new Promise((resolve) => {
    callOff = after(() => resolve(undefined), ms);
  });
  // Until the set is empty: a save that ends can start another, as an interpretation waiting on its record's save.
  const ended = async () => {
    while (!over && all.size > 0) {
      await Promise.all([...all]);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return Promise.race([ended(), limit]).then(() => {
    over = true;
    callOff();
  });
}
