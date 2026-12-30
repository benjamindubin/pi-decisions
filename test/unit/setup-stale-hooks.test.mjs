// Claude Code's hooks name a Node, this checkout's hook script and a settings file. When the checkout moved, that Node
// was removed or Claude Code's folder changed, --check says so and exits 1, and setup writes the hooks again, keeping
// what the person changed in Claude Code's settings. An install that is still right is left as it is.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox } from "../helpers/setup-run.mjs";

const commandsIn = (/** @type {string} */ path) =>
  Object.values(JSON.parse(readFileSync(path, "utf8")).hooks)
    .flat()
    .flatMap((group) => group.hooks)
    .map((hook) => hook.command);

/** Adds a key of the person's own to the settings file. @param {string} path */
const personAdds = (path) => {
  const settings = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, `${JSON.stringify({ ...settings, mine: true }, null, 2)}\n`);
};

for (const repair of [[], ["--claude-code"]])
  test(`after the checkout moved, --check reports it and setup ${repair.join("")} repairs it`, async (t) => {
    const s = sandbox(t);
    s.withPi();
    const before = s.checkout("before");
    assert.equal((await s.setup(["--claude-code"], { repo: before })).code, 0);
    personAdds(s.settings);
    const after = join(s.root, "after");
    renameSync(before, after);
    const check = await s.setup(["--check"], { repo: after });
    assert.equal(check.code, 1, check.out);
    assert.doesNotMatch(check.out, /hooks: in place/);
    assert.match(check.out, /missing: .*hook.*before\/lib\/claude-hook\.mjs/);

    const run = await s.setup(repair, { repo: after });
    assert.equal(run.code, 0, run.out);
    const commands = commandsIn(s.settings);
    assert.equal(commands.length, 2);
    for (const command of commands) assert.ok(command.includes(`'${after}/lib/claude-hook.mjs'`), command);
    assert.equal(JSON.parse(readFileSync(s.settings, "utf8")).mine, true);
    assert.equal(readlinkSync(join(s.home, ".local", "bin", "pi-decisions")), `${after}/bin/pi-decisions`);
    assert.deepEqual(s.piChanges(), [
      ["install", before],
      ["remove", before],
      ["install", after],
    ]);
    const again = await s.setup(["--check"], { repo: after });
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /hooks: in place/);
  });

test("after the Node the hooks call was removed, --check reports it and setup repairs it", async (t) => {
  const s = sandbox(t);
  s.withPi();
  const old = s.nodeAt("node-1");
  assert.equal((await s.setup(["--claude-code"], { env: { PATH: `${old}:${s.bin}` } })).code, 0);
  rmSync(old, { recursive: true });
  const env = { PATH: `${s.nodeAt("node-2")}:${s.bin}` };
  const check = await s.setup(["--check"], { env });
  assert.equal(check.code, 1, check.out);
  assert.match(check.out, /missing: .*hook.*node-1\/node/);
  const run = await s.setup([], { env });
  assert.equal(run.code, 0, run.out);
  for (const command of commandsIn(s.settings)) assert.ok(command.startsWith(`'${s.root}/node-2/node' `), command);
});

test("hooks that call another Node, still there, are in place and left as they are", async (t) => {
  const s = sandbox(t);
  s.withPi();
  assert.equal((await s.setup(["--claude-code"], { env: { PATH: `${s.nodeAt("node-1")}:${s.bin}` } })).code, 0);
  const before = readFileSync(s.settings, "utf8");
  // A file of its own, not a link to the first one, as a version manager keeps each Node.
  const other = join(s.root, "node-2");
  mkdirSync(other);
  writeFileSync(join(other, "node"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${other}:${s.bin}` };
  for (const args of [["--check"], []]) {
    const run = await s.setup(args, { env });
    assert.equal(run.code, 0, run.out);
    assert.doesNotMatch(run.out, /out of date/);
    assert.equal(readFileSync(s.settings, "utf8"), before);
  }
});

test("after Claude Code's folder changed, --check reports it and setup moves the hooks and command files", async (t) => {
  const s = sandbox(t);
  s.withPi();
  assert.equal((await s.setup(["--claude-code"])).code, 0);
  personAdds(s.settings);
  const folder = join(s.home, "claude-now");
  const env = { CLAUDE_CONFIG_DIR: folder };
  const check = await s.setup(["--check"], { env });
  assert.equal(check.code, 1, check.out);
  assert.ok(check.out.includes(s.settings), check.out);
  const run = await s.setup([], { env });
  assert.equal(run.code, 0, run.out);
  assert.equal(commandsIn(join(folder, "settings.json")).length, 2);
  assert.ok(existsSync(join(folder, "commands", "decide.md")), run.out);
  assert.ok(!existsSync(join(s.home, ".claude", "commands", "decide.md")));
  assert.deepEqual(JSON.parse(readFileSync(s.settings, "utf8")), { mine: true });
});

test("an install that is still right is left as it is", async (t) => {
  const s = sandbox(t);
  s.withPi();
  assert.equal((await s.setup(["--claude-code"])).code, 0);
  personAdds(s.settings);
  const before = readFileSync(s.settings, "utf8");
  for (const args of [[], ["--claude-code"], ["--check"]]) {
    const run = await s.setup(args);
    assert.equal(run.code, 0, run.out);
    assert.equal(readFileSync(s.settings, "utf8"), before);
  }
});

test("--check says a hook the person edited is changed, not that it was never added", async (t) => {
  const s = sandbox(t);
  assert.equal((await s.setup(["--claude-code"])).code, 0);
  writeFileSync(s.settings, readFileSync(s.settings, "utf8").replace(" stop #", " stop --mine #"));
  const check = await s.setup(["--check"]);
  assert.equal(check.code, 1, check.out);
  assert.match(check.out, /Claude Code hooks: changed/);
  assert.doesNotMatch(check.out, /hooks: not added/);
});
