// Quitting Pi waits for the records still being saved, up to quitWaitMs, whatever started the save: an answer, a start
// that files a record again, an interpretation, or a session left since for another.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../helpers/fixtures.mjs";
import { instance, session } from "../helpers/pi-session.mjs";

/**
 * A session whose script backend refuses each save while `mode("fail")` holds, and otherwise says it started and saves
 * once `release` is called. It is released when the test ends, so no script outlives it.
 * @param {import("node:test").TestContext} t
 * @param {any} [settings]
 */
function held(t, settings = {}) {
  const s = session();
  const control = join(s.cwd, "control");
  mkdirSync(control);
  const script = join(s.cwd, "save.cjs");
  writeFileSync(
    script,
    `const fs = require("node:fs"); const path = require("node:path");
const dir = ${JSON.stringify(control)};
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => {
  if (fs.readFileSync(path.join(dir, "mode"), "utf8") === "fail") process.exit(3);
  fs.writeFileSync(path.join(dir, "started"), "");
  const go = () => {
    if (!fs.existsSync(path.join(dir, "release"))) return setTimeout(go, 10);
    const out = path.join(dir, "out");
    const p = JSON.parse(input); fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, p.fileName ?? p.id + ".md"); fs.writeFileSync(file, p.markdown);
    const back = fs.readFileSync(file);
    console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: file, bytes: back.length,
      sha256: require("node:crypto").createHash("sha256").update(back).digest("hex") }));
  };
  go();
});
`,
  );
  const config = join(s.cwd, "config.json");
  const backend = { kind: "script", command: [process.execPath, script] };
  writeFileSync(config, JSON.stringify({ backend, ...settings }));
  process.env.PI_DECISIONS_CONFIG = config;
  const saved = process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "0";
  const release = () => writeFileSync(join(control, "release"), "");
  t.after(() => {
    release();
    if (saved === undefined) delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
    else process.env.PI_DECISIONS_RETRY_DELAYS_MS = saved;
  });
  const mode = (/** @type {"fail" | "save"} */ now) => writeFileSync(join(control, "mode"), now);
  mode("save");
  const receipts = () =>
    s.entries.filter((/** @type {any} */ e) => e.customType === "pi-decisions-filed" && !e.data.retrying);
  return { s, release, mode, receipts, started: () => existsSync(join(control, "started")) };
}

/** Quits, checks the quit is still waiting some turns later, lets the save go, and waits for the quit. */
async function quitWaits(/** @type {any} */ f, /** @type {() => void} */ release) {
  let ended = false;
  const quit = Promise.resolve(f.stop("quit")).then(() => {
    ended = true;
  });
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(ended, false, "the quit waits for the save");
  release();
  await quit;
}

test("a save a start files again is one a quit waits for", async (t) => {
  const h = held(t);
  h.mode("fail");
  const f = instance(h.s);
  await f.run("decide", "keep the cache");
  await until(() => h.receipts().length === 1, "the failed save");
  await f.stop("quit");
  h.mode("save");
  const g = instance(h.s);
  await until(h.started, "the save the start files again");
  await quitWaits(g, h.release);
  assert.deepEqual(
    h.receipts().map((e) => e.data.ok),
    [false, true],
    "the save ended before the quit did",
  );
});

test("a save running when another session is opened is one a quit there waits for", async (t) => {
  const h = held(t);
  const f = instance(h.s);
  await f.run("decide", "keep the cache");
  await until(h.started, "the save");
  f.stop("resume");
  // The other session holds nothing of the record, so only the save itself can keep the quit waiting.
  const g = instance(session(), { reason: "resume", fresh: true });
  await quitWaits(g, h.release);
});

test("a quit waits for an interpretation's save that starts when its record's save ends", async (t) => {
  const h = held(t);
  const f = instance(h.s);
  await f.run("decide", "keep the cache");
  await until(h.started, "the record's save");
  const answer = h.s.entries.find((/** @type {any} */ e) => e.customType === "pi-decisions-answer");
  const decisionId = answer.data.decisions[0].id;
  // The interpretation waits for the record's save, then starts its own. The tool has handed it to the Desk before it
  // returns its promise, so the quit starts at once.
  void f.tools
    .get("decision_interpret")
    .execute("interpret-1", { decisionId, text: "The person chose to keep it." }, undefined, undefined, f.ctx);
  await quitWaits(f, h.release);
  assert.equal(h.receipts().filter((e) => e.data.ok).length, 2, "both saves ended before the quit did");
});

test("a quit waits no longer than quitWaitMs, and the next start files the record it left", async (t) => {
  const h = held(t, { quitWaitMs: 200 });
  const f = instance(h.s);
  await f.run("decide", "keep the cache");
  await until(h.started, "the save");
  const start = Date.now();
  await f.stop("quit");
  // The quit ends at its 200 ms, far below this bound and the default of 3 seconds.
  assert.ok(Date.now() - start < 2_000);
  assert.equal(h.receipts().length, 0);
  h.release();
  instance(h.s);
  await until(() => h.receipts().some((e) => e.data.ok), "the record filed at the next start");
});

test("a quit with nothing being saved does not wait", () => {
  const f = instance();
  assert.equal(f.stop("quit"), undefined);
});
