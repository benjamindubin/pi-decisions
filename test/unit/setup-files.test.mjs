// What setup does to files it did not make: it writes through a person's symbolic link, stops at a settings or record
// file it cannot read, deletes only its own old record, and keeps its record true when a later step fails.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { REPO, sandbox, snapshot } from "../helpers/setup-run.mjs";

const isLink = (/** @type {string} */ path) => lstatSync(path).isSymbolicLink();

/** Setup's environment with a module loaded first that stands in for one of Node's file functions. */
const preloaded = (/** @type {string} */ root, /** @type {string} */ body) => {
  const file = join(root, "preload.mjs");
  writeFileSync(
    file,
    `import { createRequire, syncBuiltinESMExports } from "node:module";
const fs = createRequire(import.meta.url)("node:fs");
${body}
syncBuiltinESMExports();
`,
  );
  return { NODE_OPTIONS: `--import=${pathToFileURL(file).href}` };
};

for (const way of ["--restore-claude-code", "--uninstall"])
  test(`settings kept through a symbolic link stay one through setup and ${way}`, async (t) => {
    const s = sandbox(t);
    const kept = join(s.home, "dotfiles", "claude.json");
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, '{ "model": "example" }\n');
    symlinkSync("../dotfiles/claude.json", s.settings);
    assert.equal((await s.setup(["--claude-code"])).code, 0);
    assert.ok(isLink(s.settings), "still a link after setup");
    assert.match(readFileSync(kept, "utf8"), /claude-hook\.mjs/);
    const back = await s.setup([way]);
    assert.equal(back.code, 0, back.out);
    assert.ok(isLink(s.settings), "still a link after the restore");
    assert.equal(readlinkSync(s.settings), "../dotfiles/claude.json");
    assert.equal(readFileSync(kept, "utf8"), '{ "model": "example" }\n');
  });

test("a link to a settings file that is not there yet is written through, and the restore leaves the link", async (t) => {
  const s = sandbox(t);
  const kept = join(s.home, "dotfiles", "claude.json");
  symlinkSync(kept, s.settings);
  const run = await s.setup(["--claude-code"]);
  assert.equal(run.code, 0, run.out);
  assert.ok(isLink(s.settings), "still a link after setup");
  assert.equal(readlinkSync(s.settings), kept);
  assert.match(readFileSync(kept, "utf8"), /claude-hook\.mjs/);
  const back = await s.setup(["--restore-claude-code"]);
  assert.equal(back.code, 0, back.out);
  assert.equal(readlinkSync(s.settings), kept, "the link stays");
  assert.ok(!existsSync(kept), "the file setup made goes");
});

test("a link with no target where a command file goes is left as the person's", async (t) => {
  const s = sandbox(t);
  const link = join(s.home, ".claude", "commands", "decide.md");
  mkdirSync(dirname(link));
  symlinkSync(join(s.home, "gone.md"), link);
  const run = await s.setup(["--claude-code"]);
  assert.ok(isLink(link), run.out);
  assert.equal(readlinkSync(link), join(s.home, "gone.md"));
  assert.match(run.out, /decide\.md is yours/);
  await s.setup(["--restore-claude-code"]);
  assert.equal(readlinkSync(link), join(s.home, "gone.md"));
});

test("each file is written through a new temporary file with a random name", async (t) => {
  const s = sandbox(t);
  const log = join(s.root, "opened.log");
  const env = preloaded(
    s.root,
    `const { openSync, appendFileSync } = fs;
fs.openSync = (path, flags, ...rest) => {
  if (String(path).includes("/.claude/") && String(path).endsWith(".tmp"))
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ path: String(path), flags }) + "\\n");
  return openSync(path, flags, ...rest);
};`,
  );
  const run = await s.setup(["--claude-code"], { env });
  assert.equal(run.code, 0, run.out);
  const opened = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(opened.length, 4);
  for (const { path, flags } of opened) {
    assert.equal(flags, "wx", path);
    assert.match(path, /\.pi-decisions\.[0-9a-f]{12}\.tmp$/);
  }
});

test("a write that makes no progress stops with an error instead of going round forever", async (t) => {
  const s = sandbox(t);
  // The stand-in ends a setup that keeps trying, so the test fails instead of hanging.
  const env = preloaded(
    s.root,
    `let calls = 0;
fs.writeSync = () => {
  if (++calls > 3) process.exit(99);
  return 0;
};`,
  );
  const run = await s.setup(["--claude-code"], { env });
  assert.equal(run.code, 1, run.out);
  assert.match(run.out, /the write stopped after 0 of \d+ bytes/);
});

const BROKEN = /** @type {[string, (path: string) => void][]} */ ([
  ["that is not JSON", (path) => writeFileSync(path, "{ broken\n")],
  ["that holds null", (path) => writeFileSync(path, "null\n")],
  [
    "that cannot be read",
    (path) => {
      writeFileSync(path, "{}\n");
      chmodSync(path, 0o000);
    },
  ],
]);

for (const [name, spoil] of BROKEN) {
  test(`a settings file ${name} stops setup, which changes nothing`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    mkdirSync(dirname(s.config), { recursive: true });
    spoil(s.config);
    const answers = s.answers({ choice: "1", claudeCode: true });
    const before = snapshot(s.home);
    for (const args of [["--answers", answers], ["--reconfigure"]]) {
      const run = await s.setup(args);
      assert.equal(run.code, 1, run.out);
      assert.ok(run.out.includes(s.config), run.out);
      assert.deepEqual(snapshot(s.home), before);
    }
  });

  test(`an install record ${name} stops setup, which changes nothing`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    assert.equal((await s.setup(["--claude-code"])).code, 0);
    spoil(s.record);
    const before = snapshot(s.home);
    for (const args of [[], ["--check"], ["--uninstall"], ["--restore-claude-code"], ["--forget-claude-code"]]) {
      const run = await s.setup(args);
      assert.equal(run.code, 1, `${args}: ${run.out}`);
      assert.ok(run.out.includes(s.record), run.out);
      assert.deepEqual(snapshot(s.home), before, String(args));
    }
    assert.deepEqual(s.piChanges(), [["install", REPO]]);
  });
}

test("an install.json that is not setup's, beside the settings, is neither read nor deleted", async (t) => {
  const s = sandbox(t);
  const shared = join(s.home, "shared");
  mkdirSync(shared);
  const theirs = join(shared, "install.json");
  const text = '{ "name": "another tool", "pi": 3 }\n';
  writeFileSync(theirs, text);
  const env = { PI_DECISIONS_CONFIG: join(shared, "config.json") };
  for (const args of [[], ["--uninstall"]]) {
    const run = await s.setup(args, { env });
    assert.equal(run.code, 0, run.out);
    assert.ok(existsSync(theirs), `still there after setup ${args}`);
    assert.equal(readFileSync(theirs, "utf8"), text, String(args));
  }
});

test("when linking the command fails, the record still names the Pi package, and uninstall removes it", async (t) => {
  const s = sandbox(t);
  s.withPi();
  const link = join(s.home, ".local", "bin", "pi-decisions");
  mkdirSync(dirname(link), { recursive: true });
  writeFileSync(link, "someone else's\n");
  const run = await s.setup([]);
  assert.equal(run.code, 1, run.out);
  assert.equal(existsSync(s.record) && JSON.parse(readFileSync(s.record, "utf8")).pi, REPO);
  rmSync(link);
  assert.equal((await s.setup(["--uninstall"])).code, 0);
  assert.deepEqual(s.piChanges(), [
    ["install", REPO],
    ["remove", REPO],
  ]);
});

test("uninstall from another checkout removes the Pi package and the command link the record names", async (t) => {
  const s = sandbox(t);
  s.withPi();
  const before = s.checkout("before");
  assert.equal((await s.setup([], { repo: before })).code, 0);
  const link = join(s.home, ".local", "bin", "pi-decisions");
  assert.ok(isLink(link));
  const run = await s.setup(["--uninstall"]);
  assert.equal(run.code, 0, run.out);
  assert.deepEqual(s.piChanges().at(-1), ["remove", before]);
  assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined, "the link is gone");
});

for (const args of [["--restore-claude-code"], ["--uninstall"], [], ["--claude-code"]])
  test(`with a syntax error in Claude Code's settings, setup ${args} names the file and changes nothing`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    assert.equal((await s.setup(["--claude-code"])).code, 0);
    writeFileSync(s.settings, "{ broken\n");
    const before = snapshot(s.home);
    const run = await s.setup(args);
    assert.equal(run.code, 1, run.out);
    assert.ok(run.out.includes(s.settings), run.out);
    assert.match(run.out, /--forget-claude-code/);
    assert.deepEqual(snapshot(s.home), before);
    assert.deepEqual(s.piChanges(), [["install", REPO]]);
  });

test("a commands folder setup made is remembered until it can be removed", async (t) => {
  const s = sandbox(t);
  const folder = join(s.home, ".claude", "commands");
  assert.equal((await s.setup(["--claude-code"])).code, 0);
  writeFileSync(join(folder, "mine.md"), "mine\n");
  assert.equal((await s.setup(["--restore-claude-code"])).code, 0);
  rmSync(join(folder, "mine.md"));
  const run = await s.setup(["--uninstall"]);
  assert.equal(run.code, 0, run.out);
  assert.ok(!existsSync(folder), run.out);
});

for (const [name, text] of [
  ["cannot be read", "{ nope"],
  ["names no usable backend", '{"backend":{"kind":"script","command":[]}}'],
])
  test(`with a settings file that ${name}, setup and --check name no place for records`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    mkdirSync(dirname(s.config), { recursive: true });
    writeFileSync(s.config, text);
    for (const args of [[], ["--check"]]) {
      const run = await s.setup(args);
      assert.doesNotMatch(run.out, /saved to:/, run.out);
      assert.match(run.out, /No decision record can be saved until the settings file is fixed\./);
      assert.ok(run.out.includes(`missing: ${s.config}`), run.out);
    }
    assert.equal(readFileSync(s.config, "utf8"), text);
  });
