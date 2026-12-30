// After an update from version 1.0.0, setup: --check says that a decision model still set judges nothing, and what that
// version's setup changed in Claude Code can still be updated, restored and uninstalled.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { earlierSetup } from "../helpers/earlier-version.mjs";
import { REPO, sandbox } from "../helpers/setup-run.mjs";

for (const { name, old } of [
  { name: "an endpoint", old: { classifier: { url: "http://127.0.0.1:9/v1", model: "m" }, decisionCutoff: 0.4 } },
  { name: "a model in Pi", old: { classifier: { model: "example/decider" } } },
  { name: "values that were never valid", old: { classifier: 7, decisionCutoff: 2, classifierTimeoutMs: "soon" } },
])
  test(`--check says that a decision model set as ${name} judges nothing, and changes no setting`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    assert.equal((await s.setup([])).code, 0);
    mkdirSync(dirname(s.config), { recursive: true });
    const settings = JSON.stringify({ backend: { kind: "folder", path: "/records" }, ...old });
    writeFileSync(s.config, settings);
    // An unusable token, which version 1.0.0 failed the check on.
    const check = await s.setup(["--check"], { env: { PI_DECISIONS_CLASSIFIER_TOKEN: "two words\n" } });
    assert.deepEqual(check.out.split("\n").slice(0, 2), [
      "Decision records are saved to: /records",
      `pi-decisions: the messages you type are no longer judged, so none is filed on its own. /decide saves a decision. To stop this notice, delete classifier from ${s.config}.`,
    ]);
    assert.equal(check.code, 0, check.out);
    assert.match(check.out, /pi-decisions is installed\./);
    assert.equal((await s.setup([])).code, 0);
    assert.equal(readFileSync(s.config, "utf8"), settings, "a setup run leaves the settings as they are");
  });

test("--check says nothing about judging when no decision model is set, and reports a wrong quitWaitMs", async (t) => {
  const s = sandbox(t);
  s.withPi();
  assert.equal((await s.setup([])).code, 0);
  mkdirSync(dirname(s.config), { recursive: true });
  writeFileSync(s.config, JSON.stringify({ backend: { kind: "cwd" }, classifier: null, quitWaitMs: -1 }));
  const check = await s.setup(["--check"]);
  assert.doesNotMatch(check.out, /judged/);
  assert.ok(
    check.out.includes(`missing: ${s.config}: quitWaitMs must be a number of milliseconds, 0 or more\n`),
    check.out,
  );
  assert.equal(check.code, 1);
});

/** Whether Claude Code's folder is as it was before version 1.0.0's setup ran. @param {string} home */
function assertTakenBack(home) {
  assert.deepEqual(readdirSync(join(home, ".claude")), ["settings.json"]);
  assert.equal(readFileSync(join(home, ".claude", "settings.json"), "utf8"), '{\n  "model": "example"\n}\n');
}

for (const flag of ["--restore-claude-code", "--uninstall"])
  for (const updated of [false, true])
    test(`${flag} takes back what version 1.0.0's setup changed${updated ? ", after a setup run of this version" : ""}`, async (t) => {
      const s = sandbox(t);
      const files = earlierSetup(s.root, REPO);
      if (updated) {
        const run = await s.setup([]);
        assert.equal(run.code, 0, run.out);
        assert.match(run.out, /updated these command files.*:\n {2}\S+decisions\.md\n(?! {2})/);
        const text = readFileSync(join(s.home, ".claude", "commands", "decisions.md"), "utf8");
        assert.match(text, /^argument-hint: "\[retry\]"$/m);
        assert.equal(readFileSync(s.settings, "utf8"), files[".claude/settings.json"], "the hooks stay as they were");
      }
      const run = await s.setup([flag]);
      assert.equal(run.code, 0, run.out);
      assertTakenBack(s.home);
      if (flag === "--uninstall") assert.equal(existsSync(s.record), false);
    });
