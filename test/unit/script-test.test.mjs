// script/test, run in a throwaway copy of the repository with stand-ins for npm, script/check and the tests: a run
// stopped by a signal starts nothing after the stop and exits with 128 plus the signal's number.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";
import { run } from "../helpers/setup-run.mjs";

const root = join(import.meta.dirname, "..", "..");

/**
 * A copy of script/test and the scripts it runs, in a folder of the test's own. Its node_modules is empty, so the run
 * installs first, through the stand-in npm in `bin`. The stand-in npm marks `npm` in `marks` when it starts and ends
 * once `go` is there; the stand-in script/check marks `checks`, and the one test file marks `tests`.
 * @param {import("node:test").TestContext} t
 */
function standIns(t) {
  // Whatever the test found, the stand-in npm ends and so does the run. This hook comes before the folder's, which
  // waits for the run to exit before it removes the folder.
  let end = () => {};
  t.after(() => end());
  const dir = tempDir("pi-decisions-script-test-", t);
  const repo = join(dir, "repo");
  const bin = join(dir, "bin");
  const marks = join(dir, "marks");
  const tmp = join(dir, "tmp");
  for (const folder of [
    join(repo, "script"),
    join(repo, "test", "unit"),
    join(repo, "test", "integration"),
    bin,
    marks,
    tmp,
  ])
    mkdirSync(folder, { recursive: true });
  for (const name of ["test", "test-env", "test-workers", "test-plan.json", "test-pool.mjs", "leftovers.mjs"])
    copyFileSync(join(root, "script", name), join(repo, "script", name));
  /** @param {string} path @param {string} text */
  const script = (path, text) => {
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  };
  script(join(repo, "script", "check"), `#!/bin/sh\nprintf "%s" "$TMPDIR" >"$MARKS/checks"\n`);
  writeFileSync(join(repo, "test", "integration", "unused.test.mjs"), `throw Error("unexpected installed test");\n`);
  script(join(bin, "npm"), `#!/bin/sh\n: >"$MARKS/npm"\nuntil [ -e "$MARKS/go" ]; do sleep 0.02; done\n`);
  writeFileSync(
    join(repo, "test", "unit", "marks.test.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(\`\${process.env.MARKS}/tests\`, process.env.TMPDIR);\n`,
  );
  // The run's own node --test runs its files only outside this test runner's context.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const child = spawn(join(repo, "script", "test"), [], {
    env: { ...env, PATH: `${bin}:${process.env.PATH}`, MARKS: marks, TMPDIR: tmp },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (d) => {
    output += d;
  });
  child.stderr.on("data", (d) => {
    output += d;
  });
  const exited = untilExit(t, child);
  end = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    writeFileSync(join(marks, "go"), "");
    child.kill("SIGKILL");
  };
  return { child, marks, exited, output: () => output };
}

/** @param {ReturnType<typeof standIns>} run */
async function waitForInstall(run) {
  while (!existsSync(join(run.marks, "npm"))) {
    if (run.child.exitCode !== null || run.child.signalCode !== null) {
      assert.fail(`script/test stopped before npm (${run.child.signalCode ?? run.child.exitCode}): ${run.output()}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("a run stopped by SIGTERM while it installs starts neither the checks nor the tests, and exits 143", async (t) => {
  const run = standIns(t);
  await waitForInstall(run);
  run.child.kill("SIGTERM");
  writeFileSync(join(run.marks, "go"), "");
  await run.exited;
  assert.equal(run.child.exitCode, 143, run.output());
  assert.equal(existsSync(join(run.marks, "checks")), false, "the checks started");
  assert.equal(existsSync(join(run.marks, "tests")), false, "the tests started");
});

test("a run nobody stops installs, runs the checks and the tests, and exits 0", async (t) => {
  const run = standIns(t);
  writeFileSync(join(run.marks, "go"), "");
  await run.exited;
  assert.equal(run.child.exitCode, 0, run.output());
  assert.equal(existsSync(join(run.marks, "npm")), true, "the run installed");
  assert.equal(existsSync(join(run.marks, "checks")), true, "the checks ran");
  assert.equal(existsSync(join(run.marks, "tests")), true, "the tests ran");
  const checkTmp = readFileSync(join(run.marks, "checks"), "utf8");
  const testTmp = readFileSync(join(run.marks, "tests"), "utf8");
  assert.match(checkTmp, /\/cache$/);
  assert.match(testTmp, /\/jobs\/\d+\/tmp$/);
  assert.notEqual(checkTmp, testTmp);
  assert.equal(existsSync(testTmp), false);
  assert.equal(existsSync(checkTmp), false);
});

/**
 * `script/test --installed` in a copy of the repository on a PATH that has everything but Pi. The integration files
 * mark their names in `marks`; script/check and npm do nothing.
 * @param {import("node:test").TestContext} t
 * @param {string[]} absent  other programs left off the PATH
 */
async function installedRun(t, absent = []) {
  const dir = tempDir("pi-decisions-installed-", t);
  const repo = join(dir, "repo");
  const bin = join(dir, "bin");
  const marks = join(dir, "marks");
  const unit = join(repo, "test", "unit");
  const integration = join(repo, "test", "integration");
  for (const folder of [join(repo, "script"), unit, integration, join(repo, "node_modules"), bin, marks])
    mkdirSync(folder, { recursive: true });
  for (const name of ["test", "test-env", "test-workers", "test-plan.json", "test-pool.mjs", "leftovers.mjs"])
    copyFileSync(join(root, "script", name), join(repo, "script", name));
  writeFileSync(join(repo, "script", "check"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(process.execPath, join(bin, "node"));
  // The stand-in git says this is no repository, so the pool keeps no record of passes.
  for (const program of ["npm", "uv", "python3", "git"].filter((p) => !absent.includes(p)))
    writeFileSync(join(bin, program), `#!/bin/sh\nexit ${program === "git" ? 128 : 0}\n`, { mode: 0o755 });
  // The system's own programs, without any of the four the installed run looks for.
  for (const folder of ["/usr/bin", "/bin"])
    for (const name of readdirSync(folder))
      if (!["pi", "python3", "git", "uv", "node", "npm"].includes(name) && !existsSync(join(bin, name)))
        symlinkSync(join(folder, name), join(bin, name));
  writeFileSync(join(unit, "a.test.mjs"), "");
  const mark = (/** @type {string} */ name) =>
    `import { writeFileSync } from "node:fs";\nimport { test } from "node:test";\n` +
    `writeFileSync(\`\${process.env.MARKS}/${name}\`, "");\ntest("${name} works", () => {});\n`;
  for (const name of ["claude-code", "terminal-pick"]) writeFileSync(join(integration, `${name}.test.mjs`), mark(name));
  // A file whose tests are made in a loop, so no test's name starts a line.
  writeFileSync(
    join(integration, "terminal-loop.test.mjs"),
    `import { test } from "node:test";\nfor (const n of [1]) test(\`loop \${n}\`, () => {});\n`,
  );
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const result = await run(t, join(repo, "script", "test"), ["--installed"], {
    env: { ...env, PATH: bin, MARKS: marks, TMPDIR: dir },
  });
  return { ...result, ran: readdirSync(marks).sort() };
}

test("with only Pi missing, the installed run names each skipped file and still runs the Claude Code test", async (t) => {
  const result = await installedRun(t);
  assert.equal(result.code, 0, result.out);
  assert.deepEqual(result.ran, ["claude-code"], result.out);
  for (const file of ["terminal-pick", "terminal-loop"])
    assert.match(result.out, new RegExp(`skipped: ${file}\\.test\\.mjs`));
  assert.doesNotMatch(result.out, /skipped: claude-code/);
});

test("with more than Pi missing, the installed run names every integration file as skipped", async (t) => {
  const result = await installedRun(t, ["uv"]);
  assert.equal(result.code, 0, result.out);
  assert.deepEqual(result.ran, [], result.out);
  for (const file of ["claude-code", "terminal-pick", "terminal-loop"])
    assert.match(result.out, new RegExp(`skipped: ${file}\\.test\\.mjs`));
});
