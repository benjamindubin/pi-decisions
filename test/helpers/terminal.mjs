// Real Pi in a pseudo-terminal, with a scripted model, for the terminal tests in test/integration/terminal-*.test.mjs.
// Each file holds a few of them, so the test runner runs the files side by side. Two kinds of run, as the standard
// requires: on stock Pi with only this package, and with every package this computer's Pi has installed (as `pi list`
// reports them, whatever their source) loaded beside it. Set PI_DECISIONS_CAPTURE_DIR to keep each run's screen grids.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedBridgePorts } from "./bridge-ports.mjs";
import { fakeModelsJson, fakePiSettings, startFakeModel } from "./fake-model.mjs";
import { tempDir } from "./fixtures.mjs";
import { installedPackages } from "./installed.mjs";
import { KILL_TIMER_MS, runAsync } from "./run-async.mjs";

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const extension = join(repo, "extensions", "decisions.ts");
const screenHelper = join(repo, "test", "helpers", "pty-screen.py");
/** Draws "Pi has started" once Pi takes the prompt's Enter as a message; every run loads it and waits for it. */
const startedMarker = join(repo, "test", "helpers", "started-marker.ts");
// Each wait is for something on the screen, never a number of seconds. A wait written with a "timeout" carries its own
// older limit in seconds and fails when it passes. A wait without one has no limit of its own: the run's kill timer,
// KILL_TIMER_MS in test/helpers/run-async.mjs, bounds it.
export const STARTED = { until: "Pi has started" };
export const ASK = {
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
    context: "The cache holds rendered pages for about an hour.",
    project: "example",
  },
};
/** What the fake model says after asking: the ask tool returns at once, so the turn goes on and ends. */
export const WAITING = "I'll wait for your answer.";
/** Up to the answer being filed. */
export const TO_FILED = [
  STARTED,
  { send: "Ask me how to store the cache\r" },
  { until: "DECISION:", timeout: 40 },
  // The panel's last asserted row is drawn.
  { until: "Memory (recommended)" },
  { snap: "question" },
  { send: "\u001b[B" },
  { until: "→ 2. Disk" },
  { send: "\r" },
  { until: "DECISION:", timeout: 30 },
  { until: "Disk · Filed · Details" },
];
const STEPS = [
  ...TO_FILED,
  // The model's reply to the answer, so the answer has reached the model.
  { until: "Noted, using Disk." },
  { snap: "answer" },
];

/** The programs a run needs that this computer lacks; a test that runs Pi is skipped, naming them, when any is. */
export const missing = ["pi", "uv"].filter((p) => spawnSync(p, ["--version"]).status !== 0);

/** @type {Awaited<ReturnType<typeof startFakeModel>>} */
let fake;
before(async () => {
  fake = await startFakeModel();
});
after(async () => {
  await fake?.close();
});
/** The fake model of the test file that imports this helper, once its first test has started. */
export const fakeModel = () => fake;

/**
 * Runs Pi through the steps and returns the screens, the requests the model got, and the working folder.
 * @param {{ withInstalled: boolean, steps?: any[], script?: any[], extra?: string[], settings?: any,
 *   columns?: number, rows?: number, theme?: string, captureName: string, regular?: boolean, resumeRoot?: string }} options
 *   `settings`: pi-decisions settings to run with, instead of none
 *   `captureName`: the name the run's screens are kept under when PI_DECISIONS_CAPTURE_DIR is set. The test files run
 *   side by side, so each run names its own (test/unit/terminal-captures.test.mjs).
 */
export async function runPi({
  withInstalled,
  steps: plan = STEPS,
  script = [ASK, WAITING, "Noted, using Disk."],
  extra = /** @type {string[]} */ ([]),
  settings: own = undefined,
  columns = 100,
  rows = 40,
  theme,
  captureName,
  regular = false,
  resumeRoot,
}) {
  const root = resumeRoot ?? tempDir("pi-decisions-terminal-");
  const home = join(root, "home");
  const agent = join(root, "agent");
  const cwd = join(root, "work");
  // Pi's temporary folder: what Pi and the processes it starts leave there goes with this test's folder.
  const tmp = join(root, "tmp");
  for (const dir of [home, agent, cwd, tmp]) mkdirSync(dir, { recursive: true });
  const installed = withInstalled ? installedPackages(repo) : null;
  const settings = fakePiSettings();
  if (installed) {
    Object.assign(settings, { packages: installed.packages, ...(installed.theme ? { theme: installed.theme } : {}) });
    for (const file of readdirSync(installed.agent).filter((f) => /^[a-z0-9-]+\.json$/.test(f))) {
      if (
        ["settings.json", "models.json", "auth.json", "mcp.json", "mcp-auth.json", "models-store.json"].includes(file)
      )
        continue;
      writeFileSync(join(agent, file), readFileSync(join(installed.agent, file), "utf8"));
    }
  }
  if (theme) Object.assign(settings, { theme });
  if (own) writeFileSync(join(home, "pi-decisions.json"), JSON.stringify(own));
  writeFileSync(join(agent, "models.json"), JSON.stringify(fakeModelsJson(fake.baseUrl)));
  writeFileSync(join(agent, "settings.json"), JSON.stringify(settings));
  fake.setScript(script);
  const before = fake.requests.length;
  const steps = join(root, "steps.json");
  const out = join(root, "screens.json");
  writeFileSync(steps, JSON.stringify(plan));
  const loaded = [startedMarker, ...extra, extension].flatMap((file) => ["-e", file]);
  const args = withInstalled ? loaded : ["--no-extensions", ...loaded];
  // The fake model answers from this process, so Pi must run without blocking it.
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
      String(columns),
      String(rows),
      steps,
      out,
      "--",
      "pi",
      ...(resumeRoot ? ["--continue"] : []),
      ...(regular ? ["--tui-mode", "regular"] : []),
      ...args,
    ],
    {
      cwd,
      timeout: KILL_TIMER_MS,
      env: {
        ...process.env,
        ...(await isolatedBridgePorts(installed?.packages ?? [])),
        // This scripted child exercises decisions, not subscription services. Loaded bridges may register, but must
        // neither replace real endpoints nor leave detached endpoints behind after the throwaway home is removed.
        PI_DELEGATED_RUN: "1",
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        PI_DECISIONS_CONFIG: join(home, own ? "pi-decisions.json" : "no-settings.json"),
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
  const capture = process.env.PI_DECISIONS_CAPTURE_DIR;
  if (capture) {
    mkdirSync(capture, { recursive: true });
    writeFileSync(
      join(capture, `${captureName}.json`),
      JSON.stringify({ packages: installed?.packages ?? [], ...screens }, null, 1),
    );
    for (const [snap, lines] of Object.entries(screens.snapshots ?? {}))
      writeFileSync(join(capture, `${captureName}-${snap}.txt`), `${lines.join("\n")}\n`);
  }
  return { screens, requests: fake.requests.slice(before), cwd, root };
}

/**
 * The tall-panel tests for one profile: a theme, or the installed packages, each in fullscreen or regular mode, at two
 * terminal sizes.
 * @param {"dark" | "light" | "installed" | "dark-regular" | "installed-regular"} profile
 */
export function scrollTests(profile) {
  for (const [columns, rows] of [
    [80, 24],
    [120, 40],
  ]) {
    test(`${profile} at ${columns} by ${rows}: tall decision prose scrolls, the frame stays visible and the answer files`, async () => {
      const context = Array.from(
        { length: 45 },
        (_, i) => `Supporting fact ${i + 1}: keep this whole sentence readable.`,
      ).join("\n");
      const plan = [
        STARTED,
        { send: "Ask me how to store the cache\r" },
        { until: "Which storage should the cache use?" },
        { until: "Supporting fact 1:" },
        { snap: "top" },
        ...Array.from({ length: 10 }, () => ({ send: "\u001b[6~" })),
        { until: "Supporting fact 45:" },
        { until: "5. Chat about this instead" },
        { snap: "bottom" },
        { send: "2" },
        { until: "→ 2. Disk" },
        { send: "\r" },
        { until: "Disk · Filed · Details" },
        { snap: "answer" },
      ];
      const run = await runPi({
        withInstalled: profile.startsWith("installed"),
        theme: profile.startsWith("installed") ? undefined : profile.split("-")[0],
        regular: profile.endsWith("-regular"),
        columns,
        rows,
        captureName: `scroll-${profile}-${columns}x${rows}`,
        steps: plan,
        script: [{ ...ASK, args: { ...ASK.args, context } }, WAITING, "Noted, using Disk."],
      });
      assert.equal(run.screens.ok, true, JSON.stringify(run.screens));
      for (const name of ["top", "bottom"]) {
        const screen = /** @type {string[]} */ (run.screens.snapshots[name]);
        assert.equal(screen.length, rows);
        assert.ok(
          screen.some((line) => line.includes("╭─DECISION:")),
          `${name}: top frame`,
        );
        assert.ok(
          screen.some((line) => /╰─+╯/.test(line)),
          `${name}: bottom frame`,
        );
        assert.ok(
          screen.some((line) => line.includes("PgUp/PgDn")),
          `${name}: scroll instruction`,
        );
      }
      const files = readdirSync(join(run.cwd, "decisions")).filter((name) => name.endsWith(".md"));
      assert.equal(files.length, 1);
      const record = readFileSync(join(run.cwd, "decisions", files[0]), "utf8");
      assert.match(record, /Disk/);
      assert.match(record, /Supporting fact 45:/);
    });
  }
}

/** @param {{ screens: any, requests: any[], cwd: string }} run */
export function check({ screens, requests, cwd }) {
  assert.equal(
    screens.ok,
    true,
    JSON.stringify(screens.failed ?? screens.error ?? "", null, 1) + (screens.screen ?? []).join("\n"),
  );
  const question = screens.snapshots.question.join("\n");
  assert.doesNotMatch(question, /TOOL:/, "no second frame around the tool");
  assert.match(question, /╭─DECISION: ─/);
  assert.match(question, /Which storage should the cache use\?/);
  assert.match(question, /Memory \(recommended\)/);
  const answer = screens.snapshots.answer.join("\n");
  assert.match(answer, /╭─DECISION: ─/);
  assert.match(answer, /✓ Which storage should the cache use\? ▸/);
  assert.match(answer, /Disk · Filed · Details/);
  const text = (/** @type {any} */ m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
  const all = requests.flat();
  // The tool returns at once; the answer reaches the model later, as a message that starts a turn.
  const toolResults = all.filter((/** @type {any} */ m) => m.role === "tool").map(text);
  assert.ok(
    toolResults.some((/** @type {any} */ t) => t.includes("Asked.")),
    toolResults.join("\n"),
  );
  const messages = all.filter((/** @type {any} */ m) => m.role === "user").map(text);
  assert.ok(
    messages.some(
      (/** @type {any} */ t) => t.includes('The person picked: \\"Disk\\"') || t.includes('The person picked: "Disk"'),
    ),
    messages.join("\n"),
  );
  const folder = join(cwd, "decisions");
  const [file] = readdirSync(folder).filter((n) => n.endsWith(".md"));
  assert.match(readFileSync(join(folder, file), "utf8"), /## Owner's answer \(verbatim, captured\)\n\n> Disk\n/);
}
