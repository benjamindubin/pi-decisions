// Tests remove the temporary folders they make. Every one comes from tempDir in test/helpers/fixtures.mjs, which removes
// it when its test ends, pass or fail, and only after every process the test registered has exited. No test file makes
// a temporary folder itself, and script/test runs the tests in a temporary folder of its own and fails when anything is
// left in it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";

const root = join(import.meta.dirname, "..", "..");

test("a folder made for a test is gone when the test ends, and only after the process it started has exited", async () => {
  /** @type {string} */
  let dir = "";
  let exited = false;
  await test("a test that starts a process writing into its folder", async (t) => {
    dir = tempDir("pi-decisions-temp-", t);
    const child = spawn(process.execPath, [
      "-e",
      "setTimeout(() => require('fs').writeFileSync(process.argv[1], 'x'), 300)",
      join(dir, "late.txt"),
    ]);
    child.on("exit", () => {
      exited = true;
    });
    untilExit(t, child);
    assert.ok(existsSync(dir));
  });
  assert.ok(exited, "the folder waited for the process");
  assert.ok(!existsSync(dir), "and was removed after it");
});

test("a test's folder waits for every process the test registered, with no time limit of its own", () => {
  // A folder removed while a process still writes in it fails that process; the helper never gives up waiting.
  const file = readFileSync(join(root, "test", "helpers", "fixtures.mjs"), "utf8");
  const helper = file.slice(file.indexOf("export function tempDir"), file.indexOf("export function untilExit"));
  assert.doesNotMatch(helper, /setTimeout|Promise\.race/);
  assert.match(helper, /await Promise\.all\(running\.get\(t\) \?\? \[\]\)/);
});

test("a folder made for a test that fails is removed too: node:test runs a test's after hooks whatever its result", async () => {
  // A stand-in for the test context, whose after hooks run when the test ends, as node:test runs them on a failure too.
  /** @type {(() => unknown)[]} */
  const hooks = [];
  const t = /** @type {any} */ ({ after: (/** @type {() => unknown} */ hook) => hooks.push(hook) });
  const dir = tempDir("pi-decisions-temp-", t);
  writeFileSync(join(dir, "partial.txt"), "x");
  assert.throws(() => {
    throw new Error("the test fails here");
  });
  for (const hook of hooks) await hook();
  assert.ok(!existsSync(dir));
});

test("a file's folder that late work writes into after the file ended is removed when the process exits", (t) => {
  // A test file whose test leaves work running that writes into its folder after the file's tests ended.
  const helper = new URL("../helpers/fixtures.mjs", import.meta.url).href;
  const files = tempDir("pi-decisions-late-", t);
  const tmp = tempDir("pi-decisions-late-tmp-", t);
  writeFileSync(
    join(files, "late.test.mjs"),
    `
    import { mkdirSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { test } from "node:test";
    import { tempDir } from ${JSON.stringify(helper)};
    test("leaves a late write running", () => {
      const dir = tempDir();
      setTimeout(() => {
        mkdirSync(join(dir, "decisions"), { recursive: true });
        writeFileSync(join(dir, "decisions", "late.md"), "x");
      }, 200);
    });
  `,
  );
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: "1" };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", join(files, "late.test.mjs")], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(readdirSync(tmp), [], "nothing left in the temporary folder");
});

/** Every test and helper file, with the temporary-folder calls it makes itself. */
function directCalls() {
  /** @type {string[]} */
  const found = [];
  const walk = (/** @type {string} */ folder) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(mjs|js|ts|py|sh)$/.test(name) && relative(root, path) !== join("test", "helpers", "fixtures.mjs")) {
        const text = readFileSync(path, "utf8");
        for (const call of ["mkdtemp", "mktemp -d", "TemporaryDirectory"])
          if (text.includes(call)) found.push(`${relative(root, path)}: ${call}`);
      }
    }
  };
  walk(join(root, "test"));
  return found;
}

test("no test file makes a temporary folder itself: each uses tempDir", () => {
  assert.deepEqual(
    directCalls().filter((c) => !c.startsWith(join("test", "unit", "temp-folders.test.mjs"))),
    [],
  );
});

test("script/test runs the tests with a temporary folder of its own, and the leftover check names what was left", () => {
  const text = readFileSync(join(root, "script", "test"), "utf8");
  assert.match(text, /exec node .*script\/test-pool\.mjs/);
  const plan = JSON.parse(readFileSync(join(root, "script", "test-plan.json"), "utf8"));
  assert.deepEqual(plan.jobs.at(-1), {
    name: "leftovers",
    command: ["node", "script/leftovers.mjs", "--jobs"],
    finally: true,
  });
  const clean = leftoversOfJob(() => {});
  assert.equal(clean.status, 0, clean.stderr);
  const dirty = leftoversOfJob((tmp) => {
    mkdirSync(join(tmp, "pi-decisions-abc"));
    writeFileSync(join(tmp, "stray.txt"), "x");
  });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /pi-decisions-abc/);
  assert.match(dirty.stderr, /stray\.txt/);
});

test("a temporary folder that cannot be listed fails the leftover check", (t) => {
  const jobs = tempDir("pi-decisions-jobs-", t);
  const tmp = join(jobs, "1", "tmp");
  mkdirSync(tmp, { recursive: true });
  chmodSync(tmp, 0o000);
  try {
    const final = spawnSync(process.execPath, [join(root, "script", "leftovers.mjs"), "--jobs"], {
      encoding: "utf8",
      env: { ...process.env, PI_DECISIONS_TEST_JOBS: jobs },
    });
    assert.equal(final.status, 1, final.stderr);
    assert.match(final.stderr, /cannot be listed/);
    assert.ok(final.stderr.includes(tmp));
  } finally {
    chmodSync(tmp, 0o700);
  }
});

test("Pi started by the integration tests keeps the run's temporary folder and caches in its environment", () => {
  // Each environment given to a Pi the tests start is the test's own environment with additions, so TMPDIR,
  // NODE_COMPILE_CACHE and JITI_FS_CACHE pass through; the pseudo-terminal helper starts Pi with the environment it got.
  for (const file of ["test/helpers/terminal.mjs", "test/integration/todo.test.mjs"]) {
    const text = readFileSync(join(root, file), "utf8");
    const envs = [...text.matchAll(/\benv: \{([^}]*)/g)].map((m) => m[1]);
    assert.ok(envs.length > 0, file);
    for (const env of envs) assert.match(env, /^\s*\.\.\.process\.env,/, `${file} builds an environment from scratch`);
  }
  const pty = readFileSync(join(root, "test", "helpers", "pty-screen.py"), "utf8");
  assert.match(pty, /os\.execvp\(/, "the helper runs Pi with its own environment");
  assert.doesNotMatch(pty, /execvpe|environ\[|env=/, "and builds no other");
});

/** Runs the leftover check as script/test does, over one job whose temporary folder `fill` prepares. */
function leftoversOfJob(/** @type {(tmp: string) => void} */ fill) {
  const jobs = tempDir("pi-decisions-jobs-");
  const tmp = join(jobs, "1", "tmp");
  mkdirSync(tmp, { recursive: true });
  fill(tmp);
  return spawnSync(process.execPath, [join(root, "script", "leftovers.mjs"), "--jobs"], {
    encoding: "utf8",
    env: { ...process.env, PI_DECISIONS_TEST_JOBS: jobs },
  });
}

/** The environment script/test gives the tests, for a run folder `run`, read from script/test-env as it sources it. */
function runEnvironment(/** @type {string} */ run) {
  const r = spawnSync("sh", ["-c", `run="$1"; . script/test-env; env`, "sh", run], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return Object.fromEntries(
    r.stdout
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

test("script/test gives Node's and Pi's caches a folder of their own inside the run folder, and turns the loader's file cache off", (t) => {
  const run = tempDir("pi-decisions-run-", t);
  const env = runEnvironment(run);
  assert.equal(env.JITI_FS_CACHE, "false");
  assert.equal(env.NODE_COMPILE_CACHE, join(run, "cache", "node-compile-cache"));
  const text = readFileSync(join(root, "script", "test"), "utf8");
  assert.match(text, /\. script\/test-env/);
  assert.match(
    text,
    /PI_DECISIONS_TEST_CACHE="\$run\/cache"/,
    "the checkers keep their files in the run's cache folder",
  );
});

test("an installed phase that loads an extension through Pi's loader leaves nothing in the tests' temporary folder", (t) => {
  // Pi loads extensions through jiti, which keeps a file cache in the temporary folder unless JITI_FS_CACHE turns it off.
  const run = tempDir("pi-decisions-run-", t);
  const tmp = join(run, "jobs", "1", "tmp");
  mkdirSync(tmp, { recursive: true });
  mkdirSync(join(run, "cache"));
  // Pi runs in the person's folder, with no node_modules of its own, so the loader falls back to the temporary folder.
  const work = join(run, "work");
  mkdirSync(work);
  const ext = join(work, "extension.ts");
  writeFileSync(ext, "export const loaded: number = 1;\n");
  const jitiModule = pathToFileURL(join(root, "node_modules", "jiti", "lib", "jiti.mjs")).href;
  const load = `
    const { createJiti } = await import(${JSON.stringify(jitiModule)});
    const jiti = createJiti(${JSON.stringify(join(work, "index.mjs"))});
    const mod = await jiti.import(${JSON.stringify(ext)});
    if (mod.loaded !== 1) process.exit(3);
  `;
  const phase = (/** @type {NodeJS.ProcessEnv} */ env) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", load], { cwd: work, encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    return spawnSync(process.execPath, [join(root, "script", "leftovers.mjs"), "--jobs"], {
      encoding: "utf8",
      env: { ...process.env, PI_DECISIONS_TEST_JOBS: join(run, "jobs") },
    });
  };
  /** @type {NodeJS.ProcessEnv} */
  const base = { ...process.env, TMPDIR: tmp };
  delete base.JITI_FS_CACHE;
  delete base.NODE_TEST_CONTEXT;
  const without = phase(base);
  assert.equal(without.status, 1, "without the run's environment the loader's cache is left behind");
  assert.match(without.stderr, /jiti/);
  rmSync(join(tmp, "jiti"), { recursive: true, force: true });
  const withRun = phase({ ...base, ...runEnvironment(run), TMPDIR: tmp });
  assert.equal(withRun.status, 0, withRun.stderr);
});
