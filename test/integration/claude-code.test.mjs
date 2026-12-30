// The real Claude Code with setup's hooks and command files, in a throwaway Claude Code folder: its interactive screen
// and `claude -p` both file /decide and list /decisions, and nothing reaches a model. Claude Code's screen answers a
// "/name" it does not know with "Unknown command" before any hook runs; the command files make the commands known, and
// the hook then blocks each one before a model is asked.
//
// No model request can succeed: Claude Code runs with a made-up API key against an address where nothing listens, with
// $CLAUDE_CONFIG_DIR and HOME in the test's folder, so it never reads the person's own sign-in or settings. The screen
// helper runs Claude Code through `env -i`, so nothing of this process's environment reaches it except what is listed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { quote } from "../../lib/record.mjs";
import { tempDir } from "../helpers/fixtures.mjs";
import { KILL_TIMER_MS, runAsync } from "../helpers/run-async.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const screenHelper = join(repo, "test", "helpers", "pty-screen.py");
const where = (/** @type {string} */ program) => spawnSync("sh", ["-c", `command -v ${program}`], { encoding: "utf8" });
const claude = where("claude").stdout.trim();
const missing = ["claude", "uv"].filter((p) => where(p).status !== 0);
/** A made-up key: Claude Code accepts it once approved in its settings, and no service would. */
const KEY = "sk-ant-pi-decisions-test-key-0000";

/**
 * A throwaway home with setup's Claude Code hooks and command files, and Claude Code told it has been set up there.
 * @param {import("node:test").TestContext} t
 */
function install(t) {
  const root = tempDir("pi-decisions-claude-", t);
  const home = join(root, "home");
  const config = join(home, ".claude");
  const work = join(root, "work");
  const records = join(root, "records");
  for (const dir of [config, work, join(root, "tmp")]) mkdirSync(dir, { recursive: true });
  const answers = join(root, "answers.json");
  writeFileSync(answers, JSON.stringify({ choice: "2", path: records, claudeCode: true }));
  const env = {
    HOME: home,
    CLAUDE_CONFIG_DIR: config,
    XDG_STATE_HOME: join(root, "state"),
    PI_DECISIONS_CONFIG: join(root, "config.json"),
    TMPDIR: join(root, "tmp"),
  };
  // Pi is left off the path, so setup leaves Pi alone.
  const run = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), "--answers", answers], {
    encoding: "utf8",
    env: { ...env, PATH: dirname(process.execPath) },
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  writeFileSync(
    join(config, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
      // Claude Code keys a trusted folder by its real path.
      projects: { [realpathSync(work)]: { hasTrustDialogAccepted: true } },
    }),
  );
  const claudeEnv = {
    ...env,
    PATH: [dirname(process.execPath), dirname(claude), "/usr/bin", "/bin"].join(":"),
    TERM: "xterm-256color",
    ANTHROPIC_API_KEY: KEY,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  return { root, work, records, claudeEnv };
}

/** `env -i` and the listed variables, so the command gets those and nothing else. @param {Record<string, string>} env */
const cleanEnv = (env) => ["/usr/bin/env", "-i", ...Object.entries(env).map(([k, v]) => `${k}=${v}`)];

/** The records in a folder, by name. @param {string} folder */
const recordsIn = (folder) => {
  try {
    return readdirSync(folder).filter((n) => n.endsWith(".md"));
  } catch {
    return [];
  }
};

test("in Claude Code's interactive screen, /decide is filed with the words as Claude Code passes them and /decisions lists it, with no model asked", {
  skip: missing.length ? `needs ${missing.join(" and ")}` : false,
}, async (t) => {
  const { root, work, records, claudeEnv } = install(t);
  const steps = join(root, "steps.json");
  const out = join(root, "screens.json");
  writeFileSync(
    steps,
    JSON.stringify([
      { until: "Claude Code v" },
      // The prompt row; the step after it waits for the typed words to show before pressing Enter.
      { until: "❯" },
      { send: "/decide   Use the blue theme for the dashboard." },
      { until: "/decide   Use the blue theme" },
      { send: "\r" },
      { until: "Filed as" },
      { snap: "decide" },
      { send: "/decisions" },
      { until: "/decisions" },
      { send: "\r" },
      { until: "  ->  " },
      { snap: "decisions" },
    ]),
  );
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
      "120",
      "40",
      steps,
      out,
      "--",
      ...cleanEnv(claudeEnv),
      claude,
    ],
    { cwd: work, env: process.env, timeout: KILL_TIMER_MS },
  );
  const screens = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(
    screens.ok,
    true,
    `${JSON.stringify(screens.failed ?? "")}\n${(screens.screen ?? []).join("\n")}\n${run.stderr}`,
  );
  const decide = screens.snapshots.decide.join("\n");
  assert.doesNotMatch(decide, /Unknown command/);
  assert.match(decide, /UserPromptSubmit operation blocked by hook:/);
  const [file] = recordsIn(records);
  assert.ok(file, "a record was filed");
  // The separator after the name is the one space dropped, as in Pi.
  assert.ok(
    readFileSync(join(records, file), "utf8").includes(`\n${quote("  Use the blue theme for the dashboard.")}\n`),
    "the record holds the words with their leading spaces",
  );
  assert.match(screens.snapshots.decisions.join("\n"), /dec-[0-9a-f]{12} {2}-> {2}/);
  assert.doesNotMatch(screens.snapshots.decisions.join("\n"), /API Error|401|Unable to connect/);
});

test("claude -p files /decide the same way, with no model asked", {
  skip: missing.length ? `needs ${missing.join(" and ")}` : false,
}, (t) => {
  const { work, records, claudeEnv } = install(t);
  const run = spawnSync(claude, ["-p", "/decide \tKeep the old layout.  "], {
    cwd: work,
    encoding: "utf8",
    env: claudeEnv,
    timeout: KILL_TIMER_MS,
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout + run.stderr, /Filed as dec-[0-9a-f]{12}/);
  const [file] = recordsIn(records);
  assert.ok(file, "a record was filed");
  // claude -p passes the prompt as given, tab and trailing spaces included.
  assert.ok(readFileSync(join(records, file), "utf8").includes(`\n${quote("\tKeep the old layout.  ")}\n`));
});
