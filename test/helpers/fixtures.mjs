// Shared test helpers: a temporary folder, a checked question, and a synchronous event bus like Pi's.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach } from "node:test";
import { checkForm } from "../../lib/question.mjs";

/** Folders made for the whole file, removed when it ends. @type {string[]} */
const made = [];
/** Exits of the processes each test registered, which its folders wait for. @type {WeakMap<object, Promise<unknown>[]>} */
const running = new WeakMap();
/** Set PI_DECISIONS_KEEP to keep the folders for a look after a run. */
const remove = (/** @type {string} */ dir) => {
  if (!process.env.PI_DECISIONS_KEEP) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
};
after(() => {
  for (const dir of made) remove(dir);
});
// Work a test left running, such as a record still being filed, can write into a file's folder after the file ended and
// make it again. Once nothing is left to run and the process exits, each file folder is removed for good; this also
// covers a plain program, outside the test runner, that loads these helpers.
process.on("exit", () => {
  for (const dir of made) {
    try {
      remove(dir);
    } catch {
      // the next run's leftover check names it
    }
  }
});

/**
 * The one way a test makes a temporary folder. Given its test context `t`, the folder is removed when that test ends,
 * pass or fail, after every process registered with `untilExit` has exited; without one, when the file ends.
 * @param {string} [prefix]
 * @param {import("node:test").TestContext} [t]
 */
export function tempDir(prefix = "pi-decisions-", t = undefined) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  if (!t) {
    made.push(dir);
    return dir;
  }
  // No time limit: a process the test started is stopped by the test, and its folder goes once it has exited.
  t.after(async () => {
    await Promise.all(running.get(t) ?? []);
    remove(dir);
  });
  return dir;
}

/**
 * Registers a process the test started, so its folders are removed only after it has exited.
 * @param {import("node:test").TestContext} t
 * @param {import("node:child_process").ChildProcess} child
 */
export function untilExit(t, child) {
  const exit = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(undefined);
    else child.once("exit", () => resolve(undefined));
  });
  running.set(t, [...(running.get(t) ?? []), exit]);
  return exit;
}

export const STORAGE = {
  question: "Which storage should the cache use?",
  header: "Storage",
  options: [
    { label: "Memory", description: "fastest, lost on restart" },
    { label: "Disk", description: "survives a restart" },
  ],
  recommended: "Memory",
};
export const REGION = {
  question: "Which region should serve it?",
  header: "Region",
  options: [{ label: "East" }, { label: "West" }],
  recommended: "East",
};
export const CHECKS = {
  question: "Which checks should run before a release?",
  header: "Checks",
  options: [{ label: "Unit" }, { label: "Lint" }, { label: "Types" }],
  recommended: ["Unit", "Types"],
  multiSelect: true,
};

/** A checked form; by default the one storage question, in the "example" project. */
export function form(overrides = {}) {
  const checked = checkForm({
    questions: [STORAGE],
    context: "The cache holds rendered pages.",
    project: "example",
    ...overrides,
  });
  if (!checked.ok) throw new Error(checked.reason);
  return checked.form;
}

/** The first question of a checked form. */
export const question = (overrides = {}) => form(overrides).questions[0];

/** What Pi hands a session_start handler, for a new session without a terminal. */
export const emptySession = () => ({
  mode: "print",
  cwd: tmpdir(),
  ui: { notify: () => {} },
  sessionManager: { getEntries: () => [], getBranch: () => [], getSessionId: () => "s-1" },
});

/** An event bus that runs handlers synchronously, as Pi's does, and keeps every emitted event. */
export function bus() {
  /** @type {Map<string, Set<(data: unknown) => void>>} */
  const handlers = new Map();
  /** @type {{ channel: string, data: any }[]} */
  const seen = [];
  return {
    seen,
    on(/** @type {string} */ channel, /** @type {any} */ handler) {
      if (!handlers.has(channel)) handlers.set(channel, new Set());
      handlers.get(channel)?.add(handler);
      return () => handlers.get(channel)?.delete(handler);
    },
    emit(/** @type {string} */ channel, /** @type {any} */ data) {
      seen.push({ channel, data });
      for (const handler of handlers.get(channel) ?? []) handler(data);
    },
  };
}

/** A backend script that saves the record in the folder named by $TARGET and prints a receipt read back from disk. */
export const SCRIPT_OK = `#!/usr/bin/env node
const fs = require("node:fs"); const path = require("node:path"); const crypto = require("node:crypto");
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => {
  const p = JSON.parse(input); const dir = process.env.TARGET; fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, p.fileName); fs.writeFileSync(file, p.markdown); const back = fs.readFileSync(file);
  console.log("saving"); console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: file,
    bytes: back.length, sha256: crypto.createHash("sha256").update(back).digest("hex") }));
});
`;

/** How long a test helper waits for something before it fails, naming what it waited for. */
export const WAIT_LIMIT_MS = 5000;

/** The limits of the waits still running. A test's end clears those it left, as when it never awaited an answer. */
const limits = new Set();
afterEach(() => {
  for (const timer of limits) clearTimeout(timer);
  limits.clear();
});

/**
 * Settles as `promise` does, or rejects once `ms` have passed with an error naming what was awaited. The timer is
 * ref'd: a wait keeps the process alive until its thing arrives, the limit passes or its test ends, and never longer.
 * @template T
 * @param {Promise<T>} promise
 * @param {string | (() => string)} what
 * @param {number} ms
 * @returns {Promise<T>}
 */
export function within(promise, what, ms = WAIT_LIMIT_MS) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`waited ${ms} ms for ${typeof what === "function" ? what() : what}`)),
      ms,
    );
    limits.add(timer);
  });
  return /** @type {Promise<T>} */ (
    Promise.race([promise, limit]).finally(() => {
      clearTimeout(timer);
      limits.delete(timer);
    })
  );
}

/**
 * Waits until `check` holds, testing it at once and then every 10 ms, and fails once `ms` have passed, naming what it
 * waited for. Use it for anything another process or a later turn of the event loop completes: a test asserts such a
 * state only after waiting for it here, never after a fixed pause.
 * @param {() => boolean} check
 * @param {string | (() => string)} what
 * @param {number} ms
 */
export async function until(check, what, ms = WAIT_LIMIT_MS) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`waited ${ms} ms for ${typeof what === "function" ? what() : what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/**
 * A stand-in's state that tests wait on. `until(check, what)` resolves when `check()` holds, tested at once and again at
 * each `changed()`, which the stand-in calls when it draws a panel or sends a message; it fails as `within` does.
 */
export function watch() {
  /** @type {Set<{ check: () => boolean, resolve: () => void }>} */
  const waiters = new Set();
  return {
    changed() {
      for (const waiter of [...waiters]) {
        if (!waiter.check()) continue;
        waiters.delete(waiter);
        waiter.resolve();
      }
    },
    /**
     * @param {() => boolean} check
     * @param {string | (() => string)} what
     * @param {number} ms
     * @returns {Promise<void>}
     */
    until(check, what, ms = WAIT_LIMIT_MS) {
      if (check()) return Promise.resolve();
      /** @type {{ check: () => boolean, resolve: () => void }} */
      let waiter = { check, resolve: () => {} };
      const met = new Promise((resolve) => {
        waiter = { check, resolve: () => resolve(undefined) };
        waiters.add(waiter);
      });
      return within(met, what, ms).finally(() => waiters.delete(waiter));
    },
  };
}

/**
 * Asks with decision_ask, which returns at once, then waits for the form's first answer the model gets as a message:
 * the stand-in's `until` wakes the wait when the message is sent. Resolves like a tool result: the answer's text as
 * content, and the message's details with the tool result's. A call that asks nothing resolves with its own result. An
 * answer that does not come within `ms` fails, naming the call; a test that ends without awaiting it is not held.
 * @param {{ tools: Map<string, any>, messages: any[], ctx: any, until: ReturnType<typeof watch>["until"] }} f
 * @param {string} callId
 * @param {any} params
 */
export async function askAndAnswer(f, callId, params, ms = WAIT_LIMIT_MS) {
  const before = f.messages.length;
  const result = await f.tools.get("decision_ask").execute(callId, params, undefined, undefined, f.ctx);
  if (!result.details?.asked) return result;
  const find = () =>
    f.messages
      .slice(before)
      .find(
        (m) => m.message.customType === "pi-decisions-answer" && m.message.details?.formId === result.details.formId,
      );
  await f.until(() => find() !== undefined, `the answer to ${callId} to reach the model`, ms);
  const answer = find();
  return {
    content: [{ type: "text", text: answer.message.content }],
    details: { ...result.details, ...answer.message.details },
    asked: result,
  };
}
