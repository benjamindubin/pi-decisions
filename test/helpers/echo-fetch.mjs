// A stand-in for fetch whose error quotes the token it was given, as a request library's refusal of a header value can.
// Loaded with `--import`, it replaces the global fetch in that process; `installEchoFetch` does the same in the test's
// own process. PI_DECISIONS_TEST_ECHO says how much of the token the error quotes: "whole" or "part" (ten characters
// from inside it). No request is sent anywhere.

/**
 * Replaces the global fetch with one that fails quoting the x-classifier-token header, and returns the calls it got and
 * a function that puts the real fetch back.
 * @param {"whole" | "part"} how
 */
export function installEchoFetch(how) {
  const real = globalThis.fetch;
  /** @type {string[]} */
  const calls = [];
  globalThis.fetch = /** @type {typeof fetch} */ (
    async (/** @type {any} */ _url, /** @type {any} */ init) => {
      const value = String(init?.headers?.["x-classifier-token"] ?? "");
      calls.push(value);
      throw new TypeError(
        how === "part"
          ? `connection refused while sending header ${value.slice(3, 13)}`
          : `Headers.append: "${value}" is an invalid header value.`,
      );
    }
  );
  return { calls, restore: () => (globalThis.fetch = real) };
}

const how = process.env.PI_DECISIONS_TEST_ECHO;
if (how === "whole" || how === "part") installEchoFetch(how);
