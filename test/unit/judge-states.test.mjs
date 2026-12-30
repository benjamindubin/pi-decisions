// Every state of one typed message's judgment in Pi against every event that can move it, as lib/judgments.mjs states
// the rules (T1 to T12). Each cell is written from those rules, not from the code: the state the event leads to while
// the rest stays held, the state once every held request and save has been let go, and how many times the decision
// model was asked. A filed record's state carries the model it names: 1 for the model that judged it first, 2 for the
// model a changed setting names. No cell may file a message twice.
//
//   P pending   R running   V ready, not recorded   N recorded no   U recorded unreachable   S saving   F saved
//   X failed: the save ended without a receipt, after the Desk's retries
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ANSWER_ENTRY, FILED_ENTRY, JUDGE_ENTRY } from "../../lib/desk.mjs";
import { phase } from "../../lib/judgments.mjs";
import { readFront } from "../../lib/record.mjs";
import { until } from "../helpers/fixtures.mjs";
import { instance, session, settle } from "../helpers/pi-session.mjs";
import { standIn } from "../helpers/stand-in.mjs";

/** The message whose judgment each row follows; any other message is a no. */
const TEXT = "drop the cache";
const OTHER = "an unrelated note";
const UNREACHABLE = "http://127.0.0.1:9/v1";

/**
 * A script backend that saves only once its release file is there, so a save can be held. While its mode file says
 * "fail" it refuses each save: at once, or when let go.
 */
const holdingScript = (
  /** @type {string} */ control,
) => `const fs = require("node:fs"); const path = require("node:path");
const dir = ${JSON.stringify(control)};
let input = ""; process.stdin.on("data", (c) => (input += c)); process.stdin.on("end", () => {
  if (fs.readFileSync(path.join(dir, "mode"), "utf8") === "fail") process.exit(3);
  fs.writeFileSync(path.join(dir, "started"), "");
  const go = () => {
    if (!fs.existsSync(path.join(dir, "release"))) return setTimeout(go, 10);
    if (fs.readFileSync(path.join(dir, "mode"), "utf8") === "fail") process.exit(3);
    const out = path.join(dir, "out");
    const p = JSON.parse(input); fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, p.fileName); fs.writeFileSync(file, p.markdown);
    const back = fs.readFileSync(file);
    console.log(JSON.stringify({ schema: "pi-decisions.receipt.v1", id: p.id, location: file, bytes: back.length,
      sha256: require("node:crypto").createHash("sha256").update(back).digest("hex") }));
  };
  go();
});
`;

/**
 * One row's world: the session the message was typed in, the instance Pi runs now (none after a quit or while a
 * reload is under way), the stand-in decision model, which holds every request until `release` and answers `yes` for
 * the followed message, and the settings.
 * @typedef {{
 *   s: any, f: any, others: any[], server: Awaited<ReturnType<typeof standIn>>, held: (() => void)[], open: boolean,
 *   yes: number,
 *   config: string, backend: any, quitWaitMs: number, control?: string, restore: (() => void)[],
 * }} World
 */

/** Builds a world whose decision model holds each request until let go. @param {any} t @param {number} quitWaitMs */
async function world(t, quitWaitMs, backend = /** @type {any} */ ({ kind: "cwd" })) {
  /** @type {World} */
  const w = /** @type {any} */ ({ others: [], held: [], open: false, yes: 0.9, backend, quitWaitMs, restore: [] });
  w.server = await standIn((body) => {
    const p = body.state.message === TEXT ? w.yes : 0.1;
    return w.open ? p : new Promise((r) => w.held.push(() => r(p)));
  });
  t.after(w.server.close);
  w.s = session();
  w.config = join(w.s.cwd, "settings.json");
  return w;
}

/** The decision model each settings variant names. */
const MODELS = {
  on: (/** @type {string} */ url) => ({ url, model: "example-decider" }),
  changed: (/** @type {string} */ url) => ({ url, model: "another-decider" }),
  off: () => undefined,
  "not valid": () => ({ url: 5, model: "" }),
  // Named for a model in Pi's registry, which this stand-in for Pi does not have.
  "not in Pi": () => ({ model: "example/decider" }),
  unreachable: () => ({ url: UNREACHABLE, model: "unreachable-decider" }),
};

/** Writes the settings with a decision model variant, keeping the backend and quitWaitMs. @param {World} w */
function settings(w, /** @type {keyof typeof MODELS} */ variant) {
  const classifier = MODELS[variant](w.server.url);
  writeFileSync(
    w.config,
    JSON.stringify({ backend: w.backend, quitWaitMs: w.quitWaitMs, ...(classifier ? { classifier } : {}) }),
  );
  process.env.PI_DECISIONS_CONFIG = w.config;
}

/** Lets every held request go. @param {World} w */
const release = (w) => {
  for (const go of w.held.splice(0)) go();
};
/** Lets a held save go. @param {World} w */
const releaseSave = (w) => {
  if (w.control) writeFileSync(join(w.control, "release"), "");
};

/** @param {World} w */
const judgeData = (w) =>
  w.s.entries.filter((/** @type {any} */ e) => e.customType === JUDGE_ENTRY).map((/** @type {any} */ e) => e.data);
/** The id of the followed message. @param {World} w */
const messageId = (w) => judgeData(w).find((/** @type {any} */ d) => d.state === "pending" && d.text === TEXT)?.id;

/** The followed message's state, with the model its record names. @param {World} w */
function observe(w) {
  const id = messageId(w);
  if (!id) return "-";
  const outcome = judgeData(w).find((/** @type {any} */ d) => d.id === id && d.outcome)?.outcome;
  if (!outcome) return { running: "R", ready: "V", none: "P" }[phase(id) ?? "none"];
  if (outcome === "skip") return "N";
  if (outcome === "unreachable") return "U";
  const answers = w.s.entries.filter(
    (/** @type {any} */ e) =>
      e.customType === ANSWER_ENTRY && readFront(e.data.decisions?.[0]?.record?.markdown ?? "").source_judge_id === id,
  );
  assert.ok(answers.length <= 1, "the message is filed once");
  if (answers.length === 0) return "recorded, not filed";
  const decision = answers[0].data.decisions[0];
  const named = readFront(decision.record.markdown).judge_model;
  const model =
    named === `example-decider at ${w.server.url}` ? "1" : named === `another-decider at ${w.server.url}` ? "2" : "?";
  const filed = w.s.entries.filter(
    (/** @type {any} */ e) => e.customType === FILED_ENTRY && e.data?.id === decision.id,
  );
  if (filed.some((/** @type {any} */ e) => e.data.ok)) return `F${model}`;
  // A save held at the backend is running, whatever an earlier attempt left in the session.
  const control = /** @type {string} */ (w.control);
  if (w.control && existsSync(join(control, "started")) && !existsSync(join(control, "release"))) return `S${model}`;
  const failed = filed.some((/** @type {any} */ e) => e.data.ok === false && !e.data.retrying);
  return `${failed ? "X" : "S"}${model}`;
}
/** How many times the decision model was asked about the followed message. @param {World} w */
const asks = (w) => w.server.got.filter((g) => g.body.state.message === TEXT).length;

/** Types a message at the prompt of the instance Pi runs now. */
const typeMessage = (/** @type {any} */ f, /** @type {string} */ text) =>
  f.emit("input", { source: "interactive", text });

/** Waits until the followed message is running at the stand-in. @param {World} w */
const untilAsked = (w) =>
  until(
    () => w.held.length > 0,
    () => "the request",
  );

/** A world whose script backend fails or holds each save, as its mode file says. @param {any} t @param {number} ms */
async function scriptWorld(t, ms, mode = "hold") {
  const w = await world(t, ms);
  w.control = join(w.s.cwd, "control");
  mkdirSync(w.control);
  writeFileSync(join(w.control, "mode"), mode);
  const script = join(w.s.cwd, "save.cjs");
  writeFileSync(script, holdingScript(w.control));
  w.backend = { kind: "script", command: [process.execPath, script] };
  // The Desk's retries come at once, so a save that fails ends failed within the row.
  const saved = process.env.PI_DECISIONS_RETRY_DELAYS_MS;
  process.env.PI_DECISIONS_RETRY_DELAYS_MS = "0";
  w.restore.push(() => {
    if (saved === undefined) delete process.env.PI_DECISIONS_RETRY_DELAYS_MS;
    else process.env.PI_DECISIONS_RETRY_DELAYS_MS = saved;
  });
  return w;
}

/** Whether the followed message's save has ended failed. @param {World} w */
const finalFailure = (w) =>
  w.s.entries.some((/** @type {any} */ e) => e.customType === FILED_ENTRY && e.data?.ok === false && !e.data.retrying);

/** Each state of the followed message, reached as the person and Pi reach it. */
const STATES = {
  // Left by a quit, in a session started with no decision model.
  pending: async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await world(t, ms);
    settings(w, "off");
    w.s.entries.push({
      type: "custom",
      id: "e-pending",
      customType: JUDGE_ENTRY,
      data: {
        id: "0123456789abcdef",
        text: TEXT,
        asked: null,
        model: `example-decider at ${w.server.url}`,
        state: "pending",
      },
    });
    w.f = instance(w.s);
    return w;
  },
  running: async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await world(t, ms);
    settings(w, "on");
    w.f = instance(w.s);
    typeMessage(w.f, TEXT);
    await untilAsked(w);
    return w;
  },
  // Its verdict came while another session was open in Pi.
  ready: async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await world(t, ms);
    settings(w, "on");
    w.f = instance(w.s);
    typeMessage(w.f, TEXT);
    await untilAsked(w);
    w.f.stop();
    const other = session();
    settings(w, "on");
    w.f = instance(other, { reason: "new" });
    w.others.push(w.f);
    release(w);
    await until(
      () => phase(messageId(w)) === "ready",
      () => "the verdict",
    );
    return w;
  },
  "recorded no": async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await world(t, ms);
    w.open = true;
    w.yes = 0.1;
    settings(w, "on");
    w.f = instance(w.s);
    typeMessage(w.f, TEXT);
    await until(
      () => observe(w) === "N",
      () => "the no",
    );
    w.open = false;
    return w;
  },
  // Typed, judged a yes, and its record's save is running.
  saving: async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await scriptWorld(t, ms);
    w.open = true;
    settings(w, "on");
    w.f = instance(w.s);
    typeMessage(w.f, TEXT);
    await until(
      () => existsSync(join(/** @type {string} */ (w.control), "started")),
      () => "the save",
    );
    w.open = false;
    return w;
  },
  // Its save failed before a quit, and the next start is filing it again.
  "saving, filed again at a start": async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await scriptWorld(t, ms, "fail");
    w.open = true;
    settings(w, "on");
    const f = instance(w.s);
    typeMessage(f, TEXT);
    await until(
      () => finalFailure(w),
      () => "the failed save",
    );
    await f.stop("quit");
    writeFileSync(join(/** @type {string} */ (w.control), "mode"), "hold");
    w.f = instance(w.s);
    await until(
      () => existsSync(join(/** @type {string} */ (w.control), "started")),
      () => "the save the start files again",
    );
    w.open = false;
    return w;
  },
  // Its save failed after the Desk's retries; the backend still refuses every save.
  failed: async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await scriptWorld(t, ms, "fail");
    w.open = true;
    settings(w, "on");
    w.f = instance(w.s);
    typeMessage(w.f, TEXT);
    await until(
      () => observe(w) === "X1",
      () => "the failed save",
    );
    w.open = false;
    return w;
  },
  saved: async (/** @type {any} */ t, /** @type {number} */ ms) => {
    const w = await world(t, ms);
    w.open = true;
    settings(w, "on");
    w.f = instance(w.s);
    typeMessage(w.f, TEXT);
    await until(
      () => observe(w) === "F1",
      () => "the receipt",
    );
    w.open = false;
    return w;
  },
};

/** Stops the instance Pi runs now for a reload into the followed message's session with a settings variant. */
const reloadTo = (/** @type {keyof typeof MODELS} */ variant) => async (/** @type {World} */ w) => {
  w.f?.stop();
  settings(w, variant);
  w.f = instance(w.s, { reason: "reload" });
};

/** How long a quit waits in each row: long enough for whatever is let go to end, or short enough to pass. */
const WITHIN = 10_000;
const PAST = 150;

/** Each event, with the quitWaitMs its row's settings carry. */
const EVENTS = {
  "another message typed": { ms: 3000, run: async (/** @type {World} */ w) => typeMessage(w.f, OTHER) },
  "a reload, decision model the same": { ms: 3000, run: reloadTo("on") },
  "a reload, decision model changed": { ms: 3000, run: reloadTo("changed") },
  "a reload, decision model turned off": { ms: 3000, run: reloadTo("off") },
  "a reload, decision model not valid": { ms: 3000, run: reloadTo("not valid") },
  // T2: two messages typed then are not judged, and the person is told once.
  "a reload, decision model Pi cannot use": {
    ms: 3000,
    run: async (/** @type {World} */ w) => {
      await reloadTo("not in Pi")(w);
      typeMessage(w.f, OTHER);
      typeMessage(w.f, OTHER);
      assert.equal(w.f.notes.filter((/** @type {string} */ n) => /no message is judged/.test(n)).length, 1);
    },
  },
  "a reload, decision model unreachable": { ms: 3000, run: reloadTo("unreachable") },
  // What is held is let go while the quit waits.
  "a quit, within quitWaitMs": {
    ms: WITHIN,
    run: async (/** @type {World} */ w) => {
      const started = Date.now();
      const quit = w.f.stop("quit");
      release(w);
      releaseSave(w);
      await quit;
      assert.ok(Date.now() - started < WITHIN / 2, "the quit ended once everything had ended");
      w.f = null;
    },
  },
  "a quit, past quitWaitMs": {
    ms: PAST,
    run: async (/** @type {World} */ w) => {
      await w.f.stop("quit");
      w.f = null;
    },
  },
  // A reload is under way: the last instance has stopped and the next has not started.
  "the verdict arrives with no live instance": {
    ms: 3000,
    run: async (/** @type {World} */ w) => {
      w.f.stop();
      w.f = null;
      release(w);
    },
  },
  "the save ends": { ms: 3000, run: async (/** @type {World} */ w) => releaseSave(w) },
  // The backend refuses the held save, and every save after it.
  "the save fails": {
    ms: 3000,
    run: async (/** @type {World} */ w) => {
      if (!w.control) return;
      writeFileSync(join(w.control, "mode"), "fail");
      const held = existsSync(join(w.control, "started"));
      releaseSave(w);
      if (held)
        await until(
          () => finalFailure(w),
          () => "the failed save",
        );
    },
  },
  // A session switch: the instance for another session starts, and the followed message's session has none.
  "another session opened": {
    ms: 3000,
    run: async (/** @type {World} */ w) => {
      w.f.stop();
      const other = session();
      process.env.PI_DECISIONS_CONFIG = w.config;
      w.f = instance(other, { reason: "new" });
      w.others.push(w.f);
    },
  },
  "a resume after a quit": {
    ms: PAST,
    run: async (/** @type {World} */ w) => {
      await w.f.stop("quit");
      // A new Pi process loads the extension's modules again.
      w.f = instance(w.s, { reason: "resume", fresh: true });
    },
  },
};

// Columns, in order: another message typed; a reload with the decision model the same, changed, turned off, not valid,
// one Pi cannot use, unreachable; a quit within quitWaitMs; a quit past it; the verdict with no live instance; the save
// ends; the save fails; another session opened; a resume after a quit. Each cell: the state after the event, the state once everything
// held is let go, the times asked.
const EXPECTED = {
  // T6 keeps it pending without a decision model; T5 judges it by the model set now; T12 after a quit is T6 here.
  pending:
    "P P 0 | R F1 1 | R F2 1 | P P 0 | P P 0 | P P 0 | U U 0 | P P 0 | P P 0 | P P 0 | P P 0 | P P 0 | P P 0 | P P 0",
  // T3 at every reload, whatever the settings, naming the model that started it; T9, T10, T8; T12 asks again.
  running:
    "R F1 1 | R F1 1 | R F1 1 | R F1 1 | R F1 1 | R F1 1 | R F1 1 | F1 F1 1 | P P 1 | V V 1 | R F1 1 | R F1 1 | R V 1 | R F1 2",
  // T4 at every reload. A quit stops it (T10): with its session not open there is nowhere to record the verdict, so the
  // next start of that session asks the decision model again (T12). This keeps the behavior before the rebuild.
  ready:
    "V V 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | P P 1 | P P 1 | V V 1 | V V 1 | V V 1 | V V 1 | R F1 2",
  "recorded no":
    "N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1 | N N 1",
  // A save the old instance left has no receipt in the session, and the next start files the record again.
  saving:
    "S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | F1 F1 1 | S1 S1 1 | S1 S1 1 | F1 F1 1 | X1 X1 1 | S1 S1 1 | S1 F1 1",
  // T12: the save a start files again is one a quit waits for. A save the old instance left ends with no receipt in the
  // session, so the session still shows the earlier failure (X) until the next start files it again.
  "saving, filed again at a start":
    "S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | S1 F1 1 | F1 F1 1 | S1 X1 1 | S1 X1 1 | F1 F1 1 | X1 X1 1 | S1 X1 1 | S1 F1 1",
  saved:
    "F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1 | F1 F1 1",
  // T11: a save ends saved or failed; a failed one is filed again at each start, and fails again here.
  failed:
    "X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1 | X1 X1 1",
};

/** Combinations of a state and an event kept as cases of their own, each named for what has to hold. */
const NAMED = {
  "saving, filed again at a start × a quit, within quitWaitMs": "a recovered save is one a quit waits for",
  "running × a reload, decision model changed": "the record names the model that judged it, not the one set now",
  "running × a reload, decision model turned off": "a reload to a turned-off decision model still takes it over",
  "running × a reload, decision model not valid": "a reload to a decision model not valid still takes it over",
};

const events = Object.keys(EVENTS);
for (const [state, row] of Object.entries(EXPECTED)) {
  const cells = row.split("|").map((cell) => cell.trim().split(/\s+/));
  assert.equal(cells.length, events.length, state);
  events.forEach((event, i) => {
    const [now, after, asked] = cells[i];
    const name = `${state} × ${event}`;
    const named = NAMED[/** @type {keyof typeof NAMED} */ (name)];
    test(`${name}: ${now}, then ${after}, asked ${asked}${named ? ` (${named})` : ""}`, async (t) => {
      const { ms, run } = EVENTS[/** @type {keyof typeof EVENTS} */ (event)];
      const w = await STATES[/** @type {keyof typeof STATES} */ (state)](t, ms);
      try {
        await run(w);
        // What the event starts ends in a backend process, at the stand-in or in a later turn of the event loop, so the
        // state it leads to is waited for. The row lets nothing else go until after, so that state holds.
        await until(
          () => observe(w) === now,
          () => `${now} after the event, with the state at ${observe(w)}`,
        );
        await settle();
        assert.equal(observe(w), now, "after the event, before anything held is let go");
        w.open = true;
        release(w);
        releaseSave(w);
        await settle();
        await settle();
        await until(
          () => observe(w) === after,
          () => `${after}, with the state at ${observe(w)}`,
        );
        assert.equal(asks(w), Number(asked), "times the decision model was asked");
      } finally {
        w.open = true;
        release(w);
        releaseSave(w);
        for (const f of [w.f, ...w.others]) await f?.stop("quit");
        for (const undo of w.restore) undo();
      }
    });
  });
}
