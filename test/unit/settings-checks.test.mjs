// A setting that can never work is reported when the settings file is read, by its name, not at the first save.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { backendFrom, loadConfig } from "../../lib/config.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

/** The settings as read from a file that holds `data`. @param {any} t @param {unknown} data */
function read(t, data) {
  const path = join(tempDir(undefined, t), "config.json");
  writeFileSync(path, JSON.stringify(data));
  return { path, config: loadConfig({ PI_DECISIONS_CONFIG: path }) };
}

test("a script backend's time limit that is not a number of milliseconds above 0 is reported by name", (t) => {
  const backend = { kind: "script", command: ["save-record"] };
  for (const timeoutMs of ["30s", "30000", -1, 0, true, [], {}]) {
    const { path, config } = read(t, { backend: { ...backend, timeoutMs } });
    assert.equal(
      config.problem,
      `${path}: backend.timeoutMs must be a number of milliseconds, more than 0`,
      JSON.stringify(timeoutMs),
    );
  }
  for (const given of [{}, { timeoutMs: null }, { timeoutMs: 1 }, { timeoutMs: 30_000 }, { timeoutMs: 1500.5 }]) {
    const { config } = read(t, { backend: { ...backend, ...given } });
    assert.equal(config.problem, undefined, JSON.stringify(given));
    assert.deepEqual(config.backend, { ...backend, ...given });
  }
});

test("a quitWaitMs that is no number of milliseconds is reported, and the default stays in force", (t) => {
  for (const quitWaitMs of ["3s", -1, null, true, []]) {
    const { path, config } = read(t, { backend: { kind: "cwd" }, quitWaitMs });
    assert.equal(config.quitProblem, `${path}: quitWaitMs must be a number of milliseconds, 0 or more`);
    assert.equal(config.quitWaitMs, 3000);
    assert.equal(config.problem, undefined);
  }
  const both = read(t, { backend: { kind: "nowhere" }, quitWaitMs: -1 });
  assert.equal(both.config.quitProblem, `${both.path}: quitWaitMs must be a number of milliseconds, 0 or more`);
  assert.ok(both.config.problem, "the backend is reported too");
  for (const quitWaitMs of [0, 200, 1.5]) {
    const { config } = read(t, { backend: { kind: "cwd" }, quitWaitMs });
    assert.equal(config.quitProblem, undefined);
    assert.equal(config.quitWaitMs, quitWaitMs);
  }
});

test("a records folder given as ~ alone is the home folder", () => {
  assert.deepEqual(backendFrom({ choice: "2", path: "~" }, "/h"), { kind: "folder", path: "/h" });
  assert.deepEqual(backendFrom({ choice: "2", path: "~/records" }, "/h"), { kind: "folder", path: "/h/records" });
  assert.deepEqual(backendFrom({ choice: "2", path: "/x/~" }, "/h"), { kind: "folder", path: "/x/~" });
});
