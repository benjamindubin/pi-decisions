// What setup is told, on the command line and in an answers file: anything it cannot take is named and nothing changes,
// and a relative path means the folder the person ran it from.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { REPO, run, sandbox, snapshot } from "../helpers/setup-run.mjs";

/** @type {{ name: string, args?: string[], answers?: any, says: RegExp }[]} */
const REFUSED = [
  { name: "--answers without a file name", args: ["--answers"], says: /--answers needs a file name/ },
  { name: "--answers --uninstall", args: ["--answers", "--uninstall"], says: /--answers needs a file name/ },
  { name: "uninstall without dashes", args: ["uninstall"], says: /uninstall is not a flag/ },
  {
    name: "a claudeCode answer that is not true or false",
    answers: { choice: "2", path: "/tmp/records", claudeCode: "no" },
    says: /claudeCode.*true or false/,
  },
  { name: "an answers file holding null", answers: null, says: /answers\.json.*must hold/ },
];

for (const refused of REFUSED)
  test(`${refused.name} is refused with a message, and nothing changes`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    assert.equal((await s.setup([])).code, 0);
    const args = refused.args ?? ["--answers", s.answers(refused.answers)];
    const before = snapshot(s.home);
    const result = await s.setup(args);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, refused.says);
    assert.match(result.out, /Nothing was changed/);
    assert.deepEqual(snapshot(s.home), before);
    assert.deepEqual(s.piChanges(), [["install", REPO]]);
  });

test("a relative answers file and folder answer mean the folder setup was run from", async (t) => {
  const s = sandbox(t);
  const here = join(s.root, "elsewhere");
  mkdirSync(here);
  writeFileSync(join(here, "mine.json"), JSON.stringify({ choice: "2", path: "records" }));
  const result = await run(t, "/bin/sh", [join(REPO, "script", "setup"), "--answers", "mine.json"], {
    cwd: here,
    env: { HOME: s.home, PATH: `${s.bin}:/usr/bin:/bin`, PI_DECISIONS_CONFIG: s.config },
  });
  assert.equal(result.code, 0, result.out);
  assert.equal(JSON.parse(readFileSync(s.config, "utf8")).backend.path, join(here, "records"));
});

test("a folder answer of ~ means the home folder", async (t) => {
  const s = sandbox(t);
  s.withPi();
  const result = await s.setup(["--answers", s.answers({ choice: "2", path: "~" })]);
  assert.equal(result.code, 0, result.out);
  assert.equal(JSON.parse(readFileSync(s.config, "utf8")).backend.path, s.home);
});

test("setup says which fields of an answers file it does not know, and what applies without a choice", async (t) => {
  const s = sandbox(t);
  s.withPi();
  const wrong = await s.setup(["--answers", s.answers({ folder: "/tmp/records", claude: true })]);
  assert.equal(wrong.code, 0, wrong.out);
  assert.match(
    wrong.out,
    /answers\.json has fields that setup does not know, so they change nothing: folder, claude\./,
  );
  assert.match(wrong.out, /answers\.json has no choice, so choice 1 applies/);
  assert.deepEqual(JSON.parse(readFileSync(s.config, "utf8")).backend, { kind: "cwd" });
  const right = await s.setup(["--answers", s.answers({ choice: "2", path: "~", claudeCode: false })]);
  assert.equal(right.code, 0, right.out);
  assert.doesNotMatch(right.out, /does not know|has no choice/);
});
