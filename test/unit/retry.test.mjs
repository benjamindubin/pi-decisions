// A failed save is recorded at once and retried within the session; the person is told once, only when the retries
// fail, and the failed card names the command that files it again.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { answerCard, PLAIN } from "../../lib/card.mjs";
import { Desk, FILED_ENTRY } from "../../lib/desk.mjs";
import { INFO_ENTRY } from "../../lib/info-strip.mjs";
import { bus, form, STORAGE, tempDir } from "../helpers/fixtures.mjs";

const ENTER = "\r";
const tick = () => new Promise((r) => setImmediate(r));

/**
 * A backend script that fails while the file `broken` exists in its folder, or for the first `failures` saves, and
 * otherwise saves the record and prints the receipt.
 */
/**
 * @param {string} dir
 * @returns {import("../../lib/backend.mjs").Backend}
 */
function flakyBackend(dir, failures = 0) {
  const script = join(dir, "backend.mjs");
  writeFileSync(
    script,
    `import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const dir = ${JSON.stringify(dir)};
const count = existsSync(dir + "/attempts") ? readFileSync(dir + "/attempts", "utf8").length : 0;
appendFileSync(dir + "/attempts", "x");
appendFileSync(dir + "/sessions", JSON.stringify(process.env.PI_SESSION_ID ?? null) + "\\n");
if (existsSync(dir + "/broken") || count < ${failures}) { console.error("the store is offline"); process.exit(1); }
let input = "";
for await (const chunk of process.stdin) input += chunk;
const sent = JSON.parse(input);
writeFileSync(dir + "/" + sent.fileName, sent.markdown);
console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: sent.id, location: dir + "/" + sent.fileName,
  bytes: Buffer.byteLength(sent.markdown), sha256: createHash("sha256").update(sent.markdown).digest("hex") }));
`,
  );
  return { kind: /** @type {const} */ ("script"), command: [process.execPath, script] };
}

/** How many saves the backend was asked for: one byte in its log per attempt. */
const attempts = (/** @type {string} */ dir) =>
  existsSync(join(dir, "attempts")) ? readFileSync(join(dir, "attempts"), "utf8").length : 0;

/** Waits until the check holds, or fails after the time limit. */
async function until(/** @type {() => boolean} */ check, ms = 15000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
  return true;
}

test("a save that fails is retried within the session; each failed attempt is recorded, then the receipt", async () => {
  const dir = tempDir();
  const backend = flakyBackend(dir, 2);
  /** @type {any[]} */
  const entries = [];
  /** @type {any[]} */
  const told = [];
  const d = new Desk({
    version: "1.0.0",
    append: (customType, data) => entries.push({ customType, data: structuredClone(data) }),
    backend: () => backend,
    cwd: () => dir,
    source: () => ({ harness: "pi" }),
    retryDelaysMs: [5, 5],
    onFiled: (_item, decision) => told.push(decision.filing),
    show: async (f) =>
      /** @type {any} */ ({
        kind: "submitted",
        answers: [{ questionId: f.questions[0].id, kind: "option", answer: f.questions[0].options[1].label, note: "" }],
      }),
  });
  const asked = d.ask(form({ callId: "call-1" }));
  assert.equal(asked.status, "open", "new form");
  const item = await asked.done;
  const [filing] = await item.filed;
  assert.equal(filing.ok, true, "the third attempt saved it");
  assert.equal(attempts(dir), 3);
  const filed = entries.filter((e) => e.customType === FILED_ENTRY).map((e) => e.data);
  assert.deepEqual(
    filed.map((f) => f.ok),
    [false, false, true],
    "each failed attempt is recorded at once, then the receipt",
  );
  assert.equal(told.length, 1, "whoever waits on the filing hears once, with the outcome");
  assert.equal(told[0].ok, true);
});

/**
 * The extension in a stand-in for Pi, with the backend in its settings and short retry delays.
 * @param {any} backend
 */
function fakePi(backend) {
  const cwd = tempDir();
  const config = join(cwd, "config.json");
  writeFileSync(config, JSON.stringify({ backend }));
  process.env.PI_DECISIONS_CONFIG = config;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "5,5";
  const tools = new Map();
  const handlers = new Map();
  const commands = new Map();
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
    cwd,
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
    registerCommand: (/** @type {string} */ name, /** @type {any} */ command) => commands.set(name, command),
    appendEntry: (/** @type {string} */ customType, /** @type {any} */ data) => {
      entries.push({ type: "custom", id: `e${entries.length}`, customType, data });
      if (customType === INFO_ENTRY && typeof data?.text === "string") notices.push(data.text);
    },
    sendMessage: (/** @type {any} */ message) => messages.push(message),
  };
  load(/** @type {any} */ (pi));
  handlers.get("session_start")?.({}, ctx);
  const answerAll = async () => {
    const until = Date.now() + 3000;
    while (opened < 1 || listeners.length === 0) {
      if (Date.now() > until) throw new Error("the panel did not open");
      await tick();
    }
    for (const key of [ENTER, ENTER, ENTER]) for (const l of [...listeners]) if (l(key)?.consume) break;
  };
  return { tools, commands, ctx, notices, messages, answerAll };
}

const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

test("when the retries fail, the person is told once for the whole form, and the model once", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "broken"), "");
  const f = fakePi(flakyBackend(dir));
  const running = f.tools
    .get("decision_ask")
    .execute(
      "call-1",
      { questions: [STORAGE, { ...STORAGE, question: "Which region should serve it?" }] },
      undefined,
      undefined,
      f.ctx,
    );
  await f.answerAll();
  await running;
  await until(() => f.notices.some((n) => /not filed/i.test(n)));
  await wait(400);
  assert.equal(attempts(dir), 6, "each of the two records was tried three times");
  const failures = f.notices.filter((n) => /not filed/i.test(n));
  assert.equal(failures.length, 1, `one notice, not one per record or per attempt: ${JSON.stringify(f.notices)}`);
  assert.match(failures[0], /\/decisions retry/);
  assert.equal(f.messages.filter((m) => m.customType === "pi-decisions-not-filed").length, 1);
});

test("/decisions retry files under the same decision id and original Pi session id", async (t) => {
  const inherited = process.env.PI_SESSION_ID;
  t.after(() => {
    if (inherited === undefined) delete process.env.PI_SESSION_ID;
    else process.env.PI_SESSION_ID = inherited;
  });
  process.env.PI_SESSION_ID = "inherited-session";
  const dir = tempDir(undefined, t);
  writeFileSync(join(dir, "broken"), "");
  const f = fakePi(flakyBackend(dir));
  const running = f.tools.get("decision_ask").execute("call-1", { questions: [STORAGE] }, undefined, undefined, f.ctx);
  await f.answerAll();
  await running;
  await until(() => f.notices.some((n) => /not filed/i.test(n)));
  const [id] = f.messages.find((m) => m.customType === "pi-decisions-answer").details.decisionIds;
  rmSync(join(dir, "broken"));
  f.ctx.sessionManager.getSessionId = () => "another-session";
  assert.ok(f.commands.get("decisions"), "the command exists");
  await f.commands.get("decisions").handler("retry", f.ctx);
  const sessions = readFileSync(join(dir, "sessions"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(sessions, ["s-1", "s-1", "s-1", "s-1"], "the first save and all retries name the original session");
  assert.ok(
    f.notices.some((n) => n.includes(id) && /filed/i.test(n) && !/not filed/i.test(n)),
    `the person is told the record is now filed: ${JSON.stringify(f.notices)}`,
  );
});

test("the failed card names the command that files it again", () => {
  const lines = answerCard(
    PLAIN,
    {
      kind: "submitted",
      questions: [
        { text: "Which storage?", kind: "option", answer: "Disk", note: "", filing: { ok: false, error: "offline" } },
      ],
    },
    80,
  ).join("\n");
  assert.match(lines, /Not filed/);
  assert.match(lines, /\/decisions retry/);
});
