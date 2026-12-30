/** The longest delay one Node timer can wait. Node cuts a longer one to 1 ms. */
const LONGEST_MS = 2 ** 31 - 1;

/**
 * Runs `then` after `ms`, however long that is, over as many timers as it takes.
 * @param {() => void} then
 * @param {number} ms
 * @returns {() => void} calls the wait off
 */
export function after(then, ms) {
  /** @type {NodeJS.Timeout} */
  let timer;
  const wait = (/** @type {number} */ left) => {
    timer = setTimeout(() => (left > LONGEST_MS ? wait(left - LONGEST_MS) : then()), Math.min(left, LONGEST_MS));
  };
  wait(ms);
  return () => clearTimeout(timer);
}
