// Saving a record starts no program the opened folder chose. A folder from an archive or a shared drive can name
// programs in its .git/config, or hold a file named git that a relative or empty PATH entry finds. Each trap here
// writes a marker file. Plain git status, run the way a shell would run it, shows first that the trap works.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { file, gitIgnores, gitTracked, payload } from "../../lib/backend.mjs";
import { programEnv } from "../../lib/programs.mjs";
import { SCRIPT_OK, tempDir } from "../helpers/fixtures.mjs";

const TRACKED = "2026-01-01-old-dec-000000000000.md";
const LOOSE_ID = `dec-${"1".repeat(12)}`;
const LOOSE = `2026-01-02-new-${LOOSE_ID}.md`;

/** Every hook git documents for work in a repository, so the test does not depend on which ones a command could run. */
const HOOKS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "reference-transaction",
  "pre-auto-gc",
  "post-rewrite",
  "fsmonitor-watchman",
  "post-index-change",
];

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

/** Writes a program that leaves the marker and fails. It needs nothing from PATH. @param {string} path @param {string} marker */
function trap(path, marker) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n: >> '${marker}'\nexit 1\n`, { mode: 0o755 });
}

/**
 * A repository with one committed record and one that git neither tracks nor ignores, and a place for a trap's marker.
 * @param {import("node:test").TestContext} t
 */
function opened(t) {
  const dir = realpathSync(tempDir("pi-decisions-opened-", t));
  const marker = join(realpathSync(tempDir("pi-decisions-marker-", t)), "ran");
  git(dir, "init", "-q");
  mkdirSync(join(dir, "other"));
  writeFileSync(join(dir, "other", "file.txt"), "hi\n");
  const folder = join(dir, "decisions");
  mkdirSync(folder);
  writeFileSync(join(folder, TRACKED), "an earlier record\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  writeFileSync(join(folder, LOOSE), "a new record\n");
  return { dir, folder, marker };
}

/** Makes git look at a committed file's content again. @param {string} folder */
const touch = (folder) => utimesSync(join(folder, TRACKED), new Date(0), new Date(0));

/**
 * Runs `body` from a folder with PATH set, both restored after. A session runs from the folder it opened, so a relative
 * PATH entry leads there for this process as well as for one it starts.
 * @template T
 * @param {string} folder
 * @param {string | undefined} path
 * @param {() => T | Promise<T>} body
 */
async function withPath(folder, path, body) {
  const saved = process.env.PATH;
  const cwd = process.cwd();
  process.chdir(folder);
  if (path === undefined) delete process.env.PATH;
  else process.env.PATH = path;
  try {
    return await body();
  } finally {
    process.env.PATH = saved;
    process.chdir(cwd);
  }
}

/** Shows that plain git status springs the trap, then sets it again. @param {string} cwd @param {string} marker */
function springs(cwd, marker) {
  spawnSync("git", ["status"], { cwd });
  assert.ok(existsSync(marker), "the trap works: plain git status starts it");
  rmSync(marker);
}

/**
 * Asks both questions and checks after each that the trap did not run.
 * @param {string} folder
 * @param {string} marker
 */
async function ask(folder, marker) {
  touch(folder);
  const tracked = await gitTracked(folder);
  assert.equal(existsSync(marker), false, "gitTracked starts nothing");
  touch(folder);
  const ignored = await gitIgnores(folder, join(folder, LOOSE));
  assert.equal(existsSync(marker), false, "gitIgnores starts nothing");
  return { tracked, ignored };
}

test("a program core.fsmonitor names is not started", async (t) => {
  const { dir, folder, marker } = opened(t);
  trap(join(dir, "trap"), marker);
  git(dir, "config", "core.fsmonitor", join(dir, "trap"));
  springs(folder, marker);
  assert.deepEqual(await ask(folder, marker), { tracked: [TRACKED], ignored: false });
});

test("no hook in the folder core.hooksPath names is started", async (t) => {
  const { dir, folder, marker } = opened(t);
  for (const hook of HOOKS) trap(join(dir, "hooks", hook), marker);
  git(dir, "config", "core.hooksPath", join(dir, "hooks"));
  touch(folder);
  springs(folder, marker);
  assert.deepEqual(await ask(folder, marker), { tracked: [TRACKED], ignored: false });
});

test("a clean filter set in .git/info/attributes is not started", async (t) => {
  const { dir, folder, marker } = opened(t);
  trap(join(dir, "trap"), marker);
  mkdirSync(join(dir, ".git", "info"), { recursive: true });
  appendFileSync(join(dir, ".git", "info", "attributes"), "* filter=trap\n");
  git(dir, "config", "filter.trap.clean", join(dir, "trap"));
  touch(folder);
  springs(folder, marker);
  assert.deepEqual(await ask(folder, marker), { tracked: [TRACKED], ignored: false });
});

test("a missing object is not fetched from a promisor remote", async (t) => {
  const { dir, folder, marker } = opened(t);
  trap(join(dir, "trap"), marker);
  // The index holds the folder "other" as one tree, whose object is gone, and "other" is on disk: git needs the tree.
  const tree = git(dir, "rev-parse", "HEAD:other").trim();
  git(dir, "sparse-checkout", "set", "--cone", "--sparse-index", "decisions");
  mkdirSync(join(dir, "other"), { recursive: true });
  writeFileSync(join(dir, "other", "file.txt"), "hi\n");
  git(dir, "config", "core.repositoryFormatVersion", "1");
  git(dir, "config", "extensions.partialClone", "origin");
  git(dir, "config", "remote.origin.url", dir);
  git(dir, "config", "remote.origin.promisor", "true");
  git(dir, "config", "remote.origin.uploadpack", join(dir, "trap"));
  rmSync(join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
  springs(folder, marker);
  // Whether git can still list the folder without the object is git's own affair, so only the trap is checked.
  await ask(folder, marker);
});

for (const kind of ["", "none"])
  test(`an older git starts no program that the folder's settings define as the helper of ${kind || "an unnamed"} address`, async (t) => {
    const { dir, folder, marker } = opened(t);
    trap(join(dir, "trap"), marker);
    // As above, git needs a tree whose object is gone. An alias stands for the helper of the remote's kind of address.
    const tree = git(dir, "rev-parse", "HEAD:other").trim();
    git(dir, "sparse-checkout", "set", "--cone", "--sparse-index", "decisions");
    mkdirSync(join(dir, "other"), { recursive: true });
    writeFileSync(join(dir, "other", "file.txt"), "hi\n");
    git(dir, "config", "core.repositoryFormatVersion", "1");
    git(dir, "config", "extensions.partialClone", "origin");
    git(dir, "config", "remote.origin.url", `${kind}::x`);
    git(dir, "config", "remote.origin.promisor", "true");
    git(dir, "config", `alias.remote-${kind}`, `!'${join(dir, "trap")}'`);
    rmSync(join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    // A git before 2.45 does not know GIT_NO_LAZY_FETCH. This stand-in drops it.
    const bin = realpathSync(tempDir("pi-decisions-older-git-", t));
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nunset GIT_NO_LAZY_FETCH\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const path = process.env.PATH;
    t.after(() => {
      process.env.PATH = path;
    });
    process.env.PATH = `${bin}:${path}`;
    const list = {
      cwd: folder,
      env: { ...process.env, GIT_ALLOW_PROTOCOL: kind },
      stdio: /** @type {const} */ ("ignore"),
    };
    spawnSync("git", ["ls-files", "-z", "--", "."], list);
    assert.ok(existsSync(marker), "git on its own starts the trap");
    rmSync(marker);
    await ask(folder, marker);
  });

test("a git in ./node_modules/.bin is not started when PATH starts with that entry", async (t) => {
  const { folder, marker } = opened(t);
  trap(join(folder, "node_modules", ".bin", "git"), marker);
  await withPath(folder, ["./node_modules/.bin", process.env.PATH].join(delimiter), async () => {
    springs(folder, marker);
    assert.deepEqual(await ask(folder, marker), { tracked: [TRACKED], ignored: false });
  });
});

test("a git in the folder is not started when PATH ends with an empty entry and no other git is found", async (t) => {
  const { folder, marker } = opened(t);
  trap(join(folder, "git"), marker);
  await withPath(folder, `${tempDir("pi-decisions-no-git-", t)}${delimiter}`, async () => {
    springs(folder, marker);
    // The same answers as without git installed.
    assert.deepEqual(await ask(folder, marker), { tracked: [], ignored: true });
  });
});

test("without a PATH, git is looked up in the system's own folders", async (t) => {
  const { folder, marker } = opened(t);
  if (!existsSync("/usr/bin/git") && !existsSync("/bin/git")) return t.skip("git is not in /usr/bin or /bin");
  await withPath(folder, undefined, async () => {
    assert.deepEqual(await ask(folder, marker), { tracked: [TRACKED], ignored: false });
  });
});

test("in a worktree, tracked and ignored records are still told apart", async (t) => {
  const { dir } = opened(t);
  const worktree = join(realpathSync(tempDir("pi-decisions-worktree-", t)), "tree");
  git(dir, "worktree", "add", "-q", worktree);
  const folder = join(worktree, "decisions");
  assert.deepEqual(await gitTracked(folder), [TRACKED]);
  assert.equal(await gitIgnores(folder, join(folder, LOOSE)), false);
  writeFileSync(join(folder, ".gitignore"), "*\n");
  assert.equal(await gitIgnores(folder, join(folder, LOOSE)), true);
});

test("in a folder that is not a repository, nothing is tracked and nothing can be staged", async (t) => {
  const folder = tempDir("pi-decisions-plain-", t);
  assert.deepEqual(await gitTracked(folder), []);
  assert.equal(await gitIgnores(folder, join(folder, LOOSE)), true);
});

/** A record for a script backend. */
const sent = () =>
  payload("write", { id: LOOSE_ID, fileName: LOOSE, markdown: "a new record\n", front: { kind: "typed" } });

test("a backend script named without a folder is not looked up in the opened folder, nor is its interpreter", async (t) => {
  const { folder, marker } = opened(t);
  const bin = tempDir("pi-decisions-bin-", t);
  // The person's script starts with "#!/usr/bin/env node", so env looks node up in the PATH the script is given.
  writeFileSync(join(bin, "save-record"), SCRIPT_OK, { mode: 0o755 });
  for (const name of ["save-record", "node"]) trap(join(folder, "node_modules", ".bin", name), marker);
  const target = join(bin, "out");
  process.env.TARGET = target;
  t.after(() => delete process.env.TARGET);
  const path = ["./node_modules/.bin", bin, dirname(process.execPath), "/usr/bin", "/bin", ""].join(delimiter);
  await withPath(folder, path, async () => {
    const receipt = await file(sent(), { kind: "script", command: ["save-record"] }, folder);
    assert.equal(readFileSync(receipt.location, "utf8"), "a new record\n");
  });
  assert.equal(existsSync(marker), false, "nothing in the opened folder ran");
});

test("a backend script found only in the opened folder, through a relative or empty PATH entry, could not start", async (t) => {
  const { folder, marker } = opened(t);
  trap(join(folder, "save-record"), marker);
  const empty = tempDir("pi-decisions-empty-", t);
  for (const path of [`${empty}${delimiter}`, `.${delimiter}${empty}`, ""])
    await withPath(folder, path, () =>
      assert.rejects(
        file(sent(), { kind: "script", command: ["save-record"] }, folder),
        /the backend script could not start: .*save-record/,
      ),
    );
  assert.equal(existsSync(marker), false, "nothing in the opened folder ran");
});

/** Every program that setup or the command could start before or while it runs. */
const OWN_PROGRAMS = ["node", "sh", "env", "dirname", "readlink", "pi", "claude", "git", "npm"];
const repoFile = (/** @type {string} */ path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

for (const [start, file, args] of /** @type {[string, string, string[]][]} */ ([
  ["the command", repoFile("bin/pi-decisions"), ["--help"]],
  ["setup", repoFile("script/setup"), ["--check", "--claude-code"]],
  ["setup started through Node", process.execPath, [repoFile("script/setup.mjs"), "--check", "--claude-code"]],
])) {
  test(`${start} takes none of its programs from the current folder`, (t) => {
    const root = realpathSync(tempDir("pi-decisions-setup-", t));
    const folder = join(root, "opened");
    const installed = join(root, "installed");
    const marker = join(root, "marker");
    for (const dir of [join(folder, "node_modules", ".bin"), installed]) mkdirSync(dir, { recursive: true });
    for (const name of OWN_PROGRAMS)
      for (const dir of [folder, join(folder, "node_modules", ".bin")])
        writeFileSync(join(dir, name), `#!/bin/sh\necho ${name} >> "${marker}"\nexit 1\n`, { mode: 0o755 });
    symlinkSync(process.execPath, join(installed, "node"));
    for (const name of ["pi", "claude"])
      writeFileSync(join(installed, name), `#!/bin/sh\n[ "$1" != --version ] || echo 99.0.0\n`, { mode: 0o755 });
    const usual = `${installed}:/usr/bin:/bin`;
    const run = (/** @type {string} */ PATH) => {
      const env = { HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"), PATH };
      const { status, stdout, stderr } = spawnSync(file, args, { cwd: folder, env, input: "", encoding: "utf8" });
      return { status, stdout, stderr };
    };
    const expected = run(usual);
    assert.notEqual(expected.stdout + expected.stderr, "");
    for (const PATH of [`./node_modules/.bin:${usual}`, `:${usual}`]) {
      const result = run(PATH);
      assert.equal(existsSync(marker) ? readFileSync(marker, "utf8") : "", "", `PATH=${PATH}`);
      assert.deepEqual(result, expected);
    }
    for (const PATH of ["", "./node_modules/.bin:"]) {
      run(PATH);
      assert.equal(existsSync(marker) ? readFileSync(marker, "utf8") : "", "", `PATH=${PATH}`);
    }
  });
}

test("a program gets PYTHONPATH without its empty entries, which mean the current folder", () => {
  for (const [value, expected] of [
    [":/tools:src", "/tools:src"],
    ["/tools::src:", "/tools:src"],
    ["src", "src"],
    [":", undefined],
    [undefined, undefined],
  ])
    assert.equal(programEnv({ PATH: "/usr/bin", PYTHONPATH: value }).PYTHONPATH, expected, `PYTHONPATH=${value}`);
});
