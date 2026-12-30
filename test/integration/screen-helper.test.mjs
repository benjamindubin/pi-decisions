// The screen helper reports each new screen on standard output, so the kill timer's failure shows the last screen. A
// program that draws and closes the pseudo-terminal at once must still have its last screen reported.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";
import { KILL_TIMER_MS, runAsync } from "../helpers/run-async.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const screenHelper = join(repo, "test", "helpers", "pty-screen.py");
const missing = spawnSync("uv", ["--version"]).status !== 0;

test("a program that prints a line and exits at once has that line in the screen helper's last screen report", {
  skip: missing ? "needs uv" : false,
}, async (t) => {
  const root = tempDir("pi-decisions-screen-", t);
  const steps = join(root, "steps.json");
  writeFileSync(steps, JSON.stringify([{ until: "a line this program never prints" }]));
  // Bounded by the terminal runs' kill timer.
  const r = await runAsync(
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
      join(root, "screens.json"),
      "--",
      "sh",
      "-c",
      'echo "the last line"',
    ],
    { cwd: root, env: process.env, timeout: KILL_TIMER_MS },
  );
  const screens = r.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line))
    .filter((report) => Array.isArray(report.screen));
  assert.ok(screens.length > 0, `the helper reported a screen: ${r.stdout}${r.stderr}`);
  assert.ok(
    screens.at(-1).screen.some((/** @type {string} */ line) => line.includes("the last line")),
    `the last screen report holds the line: ${JSON.stringify(screens.at(-1))}`,
  );
});
