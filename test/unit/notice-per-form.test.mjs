// The person and the model are told once per answered form when its records were not filed, however far apart the
// records' failures finish.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { bus, STORAGE, tempDir } from "../helpers/fixtures.mjs";

const tick = () => new Promise((r) => setImmediate(r));

test("two records of one form that fail a second apart give one notice and one model message", async () => {
  const dir = tempDir();
  // Fails every save; the record of the second question takes a second longer to fail.
  const script = join(dir, "backend.sh");
  writeFileSync(
    script,
    `#!/bin/sh\ninput=$(cat)\ncase "$input" in *"Which region"*) sleep 1 ;; esac\necho "the store is offline" >&2\nexit 1\n`,
    { mode: 0o755 },
  );
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [script] } }));
  process.env.PI_DECISIONS_CONFIG = config;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "5,5";
  const tools = new Map();
  const handlers = new Map();
  /** @type {((data: string) => any)[]} */
  const listeners = [];
  let opened = 0;
  /** @type {string[]} */
  const notices = [];
  /** @type {any[]} */
  const messages = [];
  /** @type {any[]} */
  const entries = [];
  const ctx = {
    mode: "tui",
    cwd: dir,
    isIdle: () => true,
    model: { provider: "example", id: "model-1" },
    ui: {
      notify: (/** @type {string} */ text) => notices.push(text),
      setStatus: () => {},
      setWidget: (/** @type {string} */ key, /** @type {any} */ content) => {
        if (key === "pi-decisions" && content) opened += 1;
      },
      onTerminalInput: (/** @type {any} */ handler) => {
        listeners.push(handler);
        return () => listeners.splice(listeners.indexOf(handler), 1);
      },
      custom: () => new Promise(() => {}),
    },
    sessionManager: {
      getEntries: () => entries,
      getBranch: () => entries,
      getSessionId: () => "s-1",
      getSessionFile: () => null,
      getLeafId: () => null,
    },
  };
  const pi = {
    events: bus(),
    on: (/** @type {string} */ name, /** @type {any} */ handler) => handlers.set(name, handler),
    registerTool: (/** @type {any} */ tool) => tools.set(tool.name, tool),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerEntryRenderer: () => {},
    registerCommand: () => {},
    appendEntry: (/** @type {string} */ customType, /** @type {any} */ data) =>
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data }),
    sendMessage: (/** @type {any} */ message) => messages.push(message),
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  const running = tools
    .get("decision_ask")
    .execute(
      "call-1",
      { questions: [STORAGE, { ...STORAGE, question: "Which region should serve it?" }] },
      undefined,
      undefined,
      ctx,
    );
  while (opened < 1 || listeners.length === 0) await tick();
  for (const key of ["\r", "\r", "\r"]) for (const l of [...listeners]) if (l(key)?.consume) break;
  await running;
  const end = Date.now() + 15000;
  while (!messages.some((m) => m.customType === "pi-decisions-not-filed") && Date.now() < end)
    await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(notices.filter((n) => /not filed/i.test(n)).length, 1, `one notice: ${JSON.stringify(notices)}`);
  assert.equal(messages.filter((m) => m.customType === "pi-decisions-not-filed").length, 1);
});
