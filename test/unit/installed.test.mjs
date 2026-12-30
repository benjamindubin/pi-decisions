// The run beside the other installed packages loads every package Pi lists as installed, whatever its source: a
// local path, an npm package, a Git repository or an object entry, each at the folder Pi resolved it to.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../helpers/fixtures.mjs";
import { installedPackages, listedPackages } from "../helpers/installed.mjs";

const PI_LIST = `User packages:
  ../../work/pi-theme
    /home/example/work/pi-theme
  npm:pi-example-tool@1.2.0
    /home/example/.pi/agent/npm/node_modules/pi-example-tool
  git:github.com/someone/pi-other@v2
    /home/example/.pi/agent/git/github.com/someone/pi-other
  {"source":"../../work/pi-objects","extensions":["main.ts"]}
    /home/example/work/pi-objects
Project packages:
  ./local-ext
    /home/example/project/local-ext
`;

test("every package pi list names is loaded, from the folder Pi resolved it to", () => {
  assert.deepEqual(listedPackages(PI_LIST, "/home/example/code/this-package"), [
    "/home/example/work/pi-theme",
    "/home/example/.pi/agent/npm/node_modules/pi-example-tool",
    "/home/example/.pi/agent/git/github.com/someone/pi-other",
    "/home/example/work/pi-objects",
    "/home/example/project/local-ext",
  ]);
});

test("chalk.dim wraps the entire resolved-folder line, including its indentation", () => {
  const colored = PI_LIST.replace(/^( {4}\/.*)$/gm, "\u001b[2m$1\u001b[22m").replace(
    /^(User|Project) packages:/gm,
    "\u001b[1m$1 packages:\u001b[22m",
  );
  assert.deepEqual(listedPackages(colored, "/home/example/work/pi-theme"), [
    "/home/example/.pi/agent/npm/node_modules/pi-example-tool",
    "/home/example/.pi/agent/git/github.com/someone/pi-other",
    "/home/example/work/pi-objects",
    "/home/example/project/local-ext",
  ]);
});

test("this package itself is left out, so it is not loaded twice", () => {
  assert.deepEqual(
    listedPackages(PI_LIST, "/home/example/work/pi-theme").includes("/home/example/work/pi-theme"),
    false,
  );
});

/**
 * Replace only the list subprocess; all package and settings reads use a temporary folder.
 * @param {import("node:test").TestContext} t
 * @param {ReturnType<typeof childProcess.spawnSync>} result
 */
function discovery(t, result) {
  const root = tempDir("pi-installed-", t);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  writeFileSync(join(root, "settings.json"), JSON.stringify({ theme: "example-theme" }));
  const call = t.mock.method(childProcess, "spawnSync", () => result);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  return { root, call };
}

/** @param {string} stdout */
const success = (stdout) => ({ status: 0, signal: null, stdout, stderr: "", pid: 1, output: [null, stdout, ""] });

test("a successful empty installation is distinct from a failed list", (t) => {
  const { root, call } = discovery(t, success("No packages installed.\n"));
  assert.deepEqual(installedPackages(root), { packages: [], theme: "example-theme", agent: root });
  assert.equal(call.mock.callCount(), 1);
  const [command, args, options] = call.mock.calls[0].arguments;
  assert.equal(command, "pi");
  assert.deepEqual(args, ["list"]);
  assert.ok(options?.env);
  assert.equal(options.env.PI_CODING_AGENT_DIR, root);
  assert.ok(typeof options.timeout === "number");
  assert.ok(options.timeout > 0 && options.timeout <= 30_000, "discovery has a finite deadline");
});

test("a nonzero list exit fails even when stdout names a package", (t) => {
  discovery(t, { ...success(PI_LIST), status: 7, stderr: "list unavailable" });
  assert.throws(() => installedPackages("/unused"), /pi list.*7.*list unavailable/s);
});

test("a failed spawn is not an empty installation", (t) => {
  const result = childProcess.spawnSync("pi", ["list"], {
    env: { PATH: "/nonexistent" },
    encoding: "utf8",
    timeout: 1000,
    killSignal: "SIGKILL",
  });
  assert.equal(
    /** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code,
    "ENOENT",
    "the fixture must fail to spawn",
  );
  discovery(t, result);
  assert.throws(() => installedPackages("/unused"), /pi list.*ENOENT/s);
});

test("a list timeout is not an empty installation", (t) => {
  const result = childProcess.spawnSync(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    encoding: "utf8",
    timeout: 100,
    killSignal: "SIGKILL",
  });
  assert.equal(
    /** @type {NodeJS.ErrnoException | undefined} */ (result.error)?.code,
    "ETIMEDOUT",
    "the fixture must time out",
  );
  discovery(t, result);
  assert.throws(() => installedPackages("/unused"), /pi list.*ETIMEDOUT/s);
});

test("a list terminated by a signal fails", (t) => {
  discovery(t, { ...success(""), status: null, signal: "SIGTERM" });
  assert.throws(() => installedPackages("/unused"), /pi list.*SIGTERM/s);
});

test("missing listed folders fail instead of silently reducing package coverage", (t) => {
  const result = success("");
  const { root } = discovery(t, result);
  const present = join(root, "present");
  const missing = join(root, "missing");
  mkdirSync(present);
  result.stdout = `User packages:\n  ./present\n    ${present}\n  ./missing\n    ${missing}\n`;
  assert.throws(
    () => installedPackages(root),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /package folder/);
      assert.ok(error.message.includes(missing), error.message);
      return true;
    },
  );
});

test("a configured package without a resolved folder fails", (t) => {
  discovery(t, success("User packages:\n  npm:pi-unresolved\n"));
  assert.throws(() => installedPackages("/unused"), /pi-unresolved.*resolved folder/s);
});

test("a listed file is not a package folder", (t) => {
  const result = success("");
  const { root } = discovery(t, result);
  const file = join(root, "not-a-folder");
  writeFileSync(file, "");
  result.stdout = `User packages:\n  ./not-a-folder\n    ${file}\n`;
  assert.throws(() => installedPackages(root), /package folder/);
});

test("discovery keeps every existing colored folder except this package", (t) => {
  const result = success("");
  const { root } = discovery(t, result);
  const folders = ["local package", "npm-package", "git-package", "object-package"].map((n) => join(root, n));
  for (const folder of folders) mkdirSync(folder);
  result.stdout = `User packages:\n${[...folders, root].map((p) => `  ${p}\n\u001b[2m    ${p}\u001b[22m`).join("\n")}\n`;
  assert.deepEqual(installedPackages(root), { packages: folders, theme: "example-theme", agent: root });
});
