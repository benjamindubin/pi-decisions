// script/setup in a throwaway home, with Pi missing from the path: the answer is saved, the command is linked,
// --check reports what is missing, and --uninstall removes only what setup installed, the settings folder included
// when setup made it and it is empty.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { backendFrom } from "../../lib/config.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** A search path with Node and nothing else. Node's own folder may hold Pi too, as npm installs programs there. */
const onlyNode = tempDir();
symlinkSync(process.execPath, join(onlyNode, "node"));

/**
 * @param {string} home
 */
function setup(home, /** @type {string[]} */ ...args) {
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
    encoding: "utf8",
    env: {
      HOME: home,
      PATH: onlyNode,
      PI_DECISIONS_CONFIG: join(home, ".config", "pi-decisions", "config.json"),
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("each answer becomes a backend: the working folder, one folder, or a script", () => {
  assert.deepEqual(backendFrom({}), { kind: "cwd" });
  assert.deepEqual(backendFrom({ choice: "2", path: "~/records" }, "/h"), { kind: "folder", path: "/h/records" });
  assert.deepEqual(backendFrom({ choice: "3", command: "save-record --to vault" }), {
    kind: "script",
    command: ["save-record", "--to", "vault"],
  });
  assert.throws(() => backendFrom({ choice: "2" }), /folder is needed/);
  assert.throws(() => backendFrom({ choice: "3", command: "" }), /must be a list/);
  assert.throws(() => backendFrom({ choice: "9" }), /1, 2 or 3/);
});

test("setup saves the answer and links the command; --check and --uninstall report and undo exactly that", () => {
  const home = tempDir();
  const answers = join(home, "answers.json");
  writeFileSync(answers, JSON.stringify({ choice: "2", path: join(home, "records") }));
  const installed = setup(home, "--answers", answers);
  assert.equal(installed.code, 0, installed.out);
  assert.match(installed.out, /Pi is not installed/);
  const config = JSON.parse(readFileSync(join(home, ".config", "pi-decisions", "config.json"), "utf8"));
  assert.deepEqual(config.backend, { kind: "folder", path: join(home, "records") });
  const link = join(home, ".local", "bin", "pi-decisions");
  assert.equal(lstatSync(link).isSymbolicLink(), true);

  const again = setup(home);
  assert.equal(again.code, 0, "running setup again is safe");

  const check = setup(home, "--check");
  assert.equal(check.code, 1);
  assert.match(check.out, new RegExp(`saved to: ${join(home, "records")}`));
  assert.match(check.out, /missing: Pi is not installed/);
  assert.doesNotMatch(check.out, /not linked/);

  const removed = setup(home, "--uninstall");
  assert.equal(removed.code, 0, removed.out);
  assert.equal(existsSync(link), false);
  assert.equal(existsSync(join(home, ".config", "pi-decisions", "config.json")), false);
  assert.match(removed.out, /records were left where they are/);
});

test("uninstall removes the settings folder setup made once it is empty, and never one it did not make", () => {
  const made = tempDir();
  const answers = join(made, "answers.json");
  writeFileSync(answers, JSON.stringify({ choice: "1" }));
  setup(made, "--answers", answers);
  assert.ok(existsSync(join(made, ".config", "pi-decisions", "config.json")));
  const gone = setup(made, "--uninstall");
  assert.equal(gone.code, 0, gone.out);
  assert.equal(existsSync(join(made, ".config", "pi-decisions")), false);

  const kept = tempDir();
  mkdirSync(join(kept, ".config", "pi-decisions"), { recursive: true });
  writeFileSync(join(kept, "answers.json"), JSON.stringify({ choice: "1" }));
  setup(kept, "--answers", join(kept, "answers.json"));
  setup(kept, "--uninstall");
  assert.equal(existsSync(join(kept, ".config", "pi-decisions")), true, "a folder that was there stays");
});

for (const flag of ["--help", "-h"]) {
  test(`${flag} prints the usage and changes nothing`, () => {
    const home = tempDir();
    const run = setup(home, flag);
    assert.equal(run.code, 0, run.out);
    for (const documented of [
      "--check",
      "--reconfigure",
      "--answers",
      "--uninstall",
      "--keep-settings",
      "--claude-code",
      "--restore-claude-code",
      "--forget-claude-code",
      "--help",
    ])
      assert.ok(run.out.includes(documented), `${documented} is in the usage`);
    assert.deepEqual(readdirSync(home), [], "nothing was written");
  });
}

test("reconfiguring the backend preserves question length, and check reports an invalid panel setting", () => {
  const home = tempDir();
  const path = join(home, ".config", "pi-decisions", "config.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: 800 }));
  const answers = join(home, "answers.json");
  writeFileSync(answers, JSON.stringify({ choice: "2", path: join(home, "records") }));
  const changed = setup(home, "--reconfigure", "--answers", answers);
  assert.equal(changed.code, 0, changed.out);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).maxQuestionLength, 800);
  writeFileSync(path, JSON.stringify({ backend: { kind: "cwd" }, maxQuestionLength: 0 }));
  const check = setup(home, "--check");
  assert.equal(check.code, 1);
  assert.match(check.out, /maxQuestionLength must be a whole number/);
});

test("an unknown flag is named with the usage, exits non-zero and changes nothing", () => {
  const home = tempDir();
  const run = setup(home, "--chek");
  assert.notEqual(run.code, 0);
  assert.match(run.out, /--chek is not a flag setup knows/);
  assert.ok(run.out.includes("--reconfigure"), "the usage follows");
  assert.deepEqual(readdirSync(home), [], "nothing was written");
});
