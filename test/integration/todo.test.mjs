// Real Pi in a pseudo-terminal, with a stand-in for a to-do list that lives below the editor. The decision panel opens
// above the editor and leaves the to-do rows where they were, while it is open, set aside, and after the answer.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeModelsJson, fakePiSettings, startFakeModel } from "../helpers/fake-model.mjs";
import { tempDir } from "../helpers/fixtures.mjs";
import { KILL_TIMER_MS, runAsync } from "../helpers/run-async.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const extension = join(repo, "extensions", "decisions.ts");
const screenHelper = join(repo, "test", "helpers", "pty-screen.py");
const TODO_ROWS = ["TODO: 1 ○ Fix the date parser", "TODO: 2 ● Run the tests", "TODO: 3 ○ Write the changelog"];
const TODO_EXTENSION = `export default function todo(pi: any) {
  pi.on("session_start", (_e: unknown, ctx: any) => {
    ctx.ui.setWidget("todo-standin", ${JSON.stringify(TODO_ROWS)}, { placement: "belowEditor" });
  });
}
`;
const ASK = {
  tool: "decision_ask",
  args: {
    questions: [
      {
        question: "Which storage should the cache use?",
        options: [
          { label: "Memory", description: "fastest, lost on restart" },
          { label: "Disk", description: "survives a restart" },
        ],
        recommended: "Memory",
      },
    ],
    project: "example",
  },
};
// Each wait is for something on the screen, never a number of seconds. A wait written with a "timeout" carries its own
// older limit in seconds and fails when it passes. A wait without one has no limit of its own: the run's kill timer,
// KILL_TIMER_MS in test/helpers/run-async.mjs, bounds it.
const STEPS = [
  // The to-do rows are drawn when the session starts, and from then on Pi takes Enter as a message.
  { until: "TODO: 1" },
  { snap: "before" },
  { send: "Ask me how to store the cache\r" },
  { until: "DECISION:", timeout: 40 },
  { until: "Memory (recommended)" },
  { snap: "open" },
  { send: "\u001b" },
  // The panel is set aside: its one-line reminder is drawn.
  { until: "+D to answer" },
  { snap: "aside" },
  { send: "\u001bd" },
  { until: "Type your own answer", timeout: 20 },
  // It comes back on the row it was left on, the first; 1 selects Memory.
  { send: "1" },
  { until: "→ 1. Memory" },
  { send: "\r" },
  { until: "Memory · Filed · Details" },
  { snap: "answered" },
];

/** @type {Awaited<ReturnType<typeof startFakeModel>>} */
let fake;
before(async () => {
  fake = await startFakeModel();
});
after(async () => {
  await fake?.close();
});

/**
 * Where the to-do rows are, measured from the editor's lower edge (the last full-width rule above them): the offset of
 * each row below that edge, or -1 when a row is not on screen.
 */
const belowEditor = (/** @type {string[]} */ lines) => {
  const first = lines.findIndex((l) => l.includes(TODO_ROWS[0]));
  let edge = -1;
  for (let i = first - 1; i >= 0; i -= 1)
    if (/^─{20,}\s*$/.test(lines[i].trim())) {
      edge = i;
      break;
    }
  return TODO_ROWS.map((row) => {
    const at = lines.findIndex((l) => l.includes(row));
    return at < 0 || edge < 0 ? -1 : at - edge;
  });
};

test("with a to-do list below the editor, the decision panel opens above the editor and leaves the to-dos in place", async () => {
  const root = tempDir("pi-decisions-todo-");
  const home = join(root, "home");
  const agent = join(root, "agent");
  const cwd = join(root, "work");
  // Pi's temporary folder: what Pi and the processes it starts leave there goes with this test's folder.
  const tmp = join(root, "tmp");
  for (const dir of [home, agent, cwd, tmp]) mkdirSync(dir, { recursive: true });
  const todo = join(root, "todo.ts");
  writeFileSync(todo, TODO_EXTENSION);
  writeFileSync(join(agent, "models.json"), JSON.stringify(fakeModelsJson(fake.baseUrl)));
  writeFileSync(join(agent, "settings.json"), JSON.stringify(fakePiSettings()));
  fake.setScript([ASK, "I'll keep going while you decide.", "Noted."]);
  const steps = join(root, "steps.json");
  const out = join(root, "screens.json");
  writeFileSync(steps, JSON.stringify(STEPS));
  const run = await runAsync(
    "uv",
    [
      "run",
      "--quiet",
      "--no-project",
      "--with",
      "pyte==0.8.2",
      "python",
      screenHelper,
      "100",
      "40",
      steps,
      out,
      "--",
    ].concat(["pi", "--no-extensions", "-e", todo, "-e", extension]),
    {
      cwd,
      timeout: KILL_TIMER_MS,
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        PI_DECISIONS_CONFIG: join(home, "no-settings.json"),
        PI_CODING_AGENT_DIR: agent,
        TMPDIR: tmp,
        PI_OFFLINE: "1",
        PI_SKIP_VERSION_CHECK: "1",
        PI_TELEMETRY: "0",
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
      },
    },
  );
  const screens = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { ok: false, error: run.stderr };
  assert.equal(
    screens.ok,
    true,
    JSON.stringify(screens.failed ?? screens.error ?? "", null, 1) + (screens.screen ?? []).join("\n"),
  );
  const before = belowEditor(screens.snapshots.before);
  assert.deepEqual(
    before,
    [1, 2, 3],
    `the to-do rows sit directly below the editor before any question:\n${screens.snapshots.before.join("\n")}`,
  );
  for (const name of ["open", "aside", "answered"]) {
    const lines = screens.snapshots[name];
    assert.deepEqual(
      belowEditor(lines),
      before,
      `the to-do rows keep their place when the panel is ${name}:\n${lines.join("\n")}`,
    );
  }
  const open = screens.snapshots.open;
  const panelRows = open
    .map((/** @type {string} */ l, /** @type {number} */ i) =>
      /DECISION:|Which storage should the cache use\?/.test(l) ? i : -1,
    )
    .filter((/** @type {number} */ i) => i >= 0);
  const firstTodo = open.findIndex((/** @type {string} */ l) => l.includes(TODO_ROWS[0]));
  assert.ok(panelRows.length > 0, "the panel is on screen");
  assert.ok(
    Math.max(...panelRows) < firstTodo,
    `the panel sits above the to-do rows, never among or below them:\n${open.join("\n")}`,
  );
});
