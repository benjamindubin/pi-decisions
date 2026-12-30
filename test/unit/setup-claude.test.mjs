// script/setup and Claude Code, in a throwaway home: with the person's yes, two hooks are added to Claude Code's user
// settings and nothing else changes; --check reports them and the decision model setting; --restore-claude-code and
// --uninstall give back the original file byte for byte. Without a terminal and without an answer, the file is left
// alone.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hookCommand } from "../../lib/claude-settings.mjs";
import { tempDir, untilExit } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ORIGINAL = '{\n    "model": "example",\n    "env": {"A": "\\u00e9"}\n}\n';

/**
 * A throwaway home with a Claude Code settings folder holding ORIGINAL.
 * @param {import("node:test").TestContext} t
 */
function home(t) {
  const dir = tempDir("pi-decisions-setup-", t);
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, ".claude", "settings.json"), ORIGINAL);
  return dir;
}

/**
 * @param {string} dir
 * @param {string[]} args
 */
function setup(dir, ...args) {
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
    encoding: "utf8",
    env: {
      HOME: dir,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: join(dir, ".config", "pi-decisions", "config.json"),
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** @param {string} dir @param {any} answers */
function answers(dir, answers) {
  const file = join(dir, "answers.json");
  writeFileSync(file, JSON.stringify(answers));
  return file;
}

const settings = (/** @type {string} */ dir) => readFileSync(join(dir, ".claude", "settings.json"), "utf8");

/**
 * Runs setup with the person's yes to Claude Code, and returns what it flushed to disk and what it renamed into place,
 * in order: a module loaded before setup replaces Node's fsyncSync and renameSync with ones that write a line to a log
 * and then do their work. A flush names the file its descriptor holds; a rename names that of the file it moves.
 * @param {string} dir
 * @param {Record<string, string>} vars  more variables for setup
 * @returns {({ flush: string } | { rename: string, to: string })[]}
 */
function flushesOfSetup(dir, vars) {
  const log = join(dir, "flushes.log");
  writeFileSync(log, "");
  const counter = join(dir, "count-flushes.mjs");
  writeFileSync(
    counter,
    `import { appendFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
const fs = createRequire(import.meta.url)("node:fs");
const { fsyncSync, renameSync } = fs;
const file = (s) => \`\${s.dev}:\${s.ino}\`;
const note = (entry) => appendFileSync(${JSON.stringify(log)}, \`\${JSON.stringify(entry)}\\n\`);
fs.fsyncSync = (fd) => { note({ flush: file(fs.fstatSync(fd)) }); fsyncSync(fd); };
fs.renameSync = (from, to) => { note({ rename: file(fs.lstatSync(from)), to: String(to) }); renameSync(from, to); };
syncBuiltinESMExports();
`,
  );
  const r = spawnSync(
    process.execPath,
    [join(repo, "script", "setup.mjs"), "--answers", answers(dir, { choice: "1", claudeCode: true })],
    {
      encoding: "utf8",
      env: {
        HOME: dir,
        PATH: dirname(process.execPath),
        PI_DECISIONS_CONFIG: join(dir, ".config", "pi-decisions", "config.json"),
        NODE_OPTIONS: `--import=${pathToFileURL(counter).href}`,
        ...vars,
      },
    },
  );
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("setup flushes each file it writes to disk before it renames the file into place", (t) => {
  const dir = home(t);
  const log = flushesOfSetup(dir, {});
  assert.ok(log.filter((entry) => "flush" in entry).length > 0);
  assert.match(settings(dir), /"hooks"/);
  // Every file setup writes is written whole beside its place and renamed into it, so the renames name them all.
  const renamed = log.flatMap((entry) => ("to" in entry ? [relative(dir, entry.to)] : []));
  assert.deepEqual([...new Set(renamed)].sort(), [
    ".claude/commands/answer.md",
    ".claude/commands/decide.md",
    ".claude/commands/decisions.md",
    ".claude/settings.json",
    ".config/pi-decisions/config.json",
    ".local/state/pi-decisions/install.json",
  ]);
  // The step before each rename flushed the very file the rename moves.
  for (const [i, entry] of log.entries()) {
    if ("to" in entry)
      assert.deepEqual(log[i - 1], { flush: entry.rename }, `${relative(dir, entry.to)} is flushed before its rename`);
  }
});

test("with the person's yes, setup adds exactly the two hooks, says which file it changed, and the revert gives the file back", (t) => {
  const dir = home(t);
  const run = setup(dir, "--answers", answers(dir, { choice: "1", claudeCode: true }));
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /Claude Code: changed this settings file:\n {2}.*\.claude\/settings\.json/);
  assert.match(run.out, /script\/setup --restore-claude-code/);
  const changed = JSON.parse(settings(dir));
  const script = join(repo, "lib", "claude-hook.mjs");
  // The node on the test's PATH, which is the folder of the node running the tests.
  const node = join(dirname(process.execPath), "node");
  assert.deepEqual(changed, {
    model: "example",
    env: { A: "é" },
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: hookCommand(node, script, "user-prompt-submit") }] }],
      Stop: [{ hooks: [{ type: "command", command: hookCommand(node, script, "stop") }] }],
    },
  });
  assert.ok(settings(dir).startsWith('{\n    "model": "example",\n    "env": {"A": "\\u00e9"},'), "earlier bytes kept");
  const check = setup(dir, "--check");
  assert.match(check.out, /Claude Code hooks: in place/);
  assert.match(check.out, /Decision model: none, so no message is judged/);
  const again = setup(dir);
  assert.match(again.out, /the hooks are already in place/);
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.equal(settings(dir), ORIGINAL, "byte for byte");
  // A later run does not ask again or add them back: the person's no stands until --claude-code.
  setup(dir);
  assert.equal(settings(dir), ORIGINAL);
  setup(dir, "--claude-code");
  assert.notEqual(settings(dir), ORIGINAL);
  const gone = setup(dir, "--uninstall");
  assert.equal(gone.code, 0, gone.out);
  assert.equal(settings(dir), ORIGINAL, "uninstall gives the file back too");
});

test("without a terminal and without an answer, Claude Code's settings are left alone and setup says how to add the hooks", (t) => {
  const dir = home(t);
  const run = setup(dir);
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /Claude Code's settings were left alone\. Run script\/setup --claude-code/);
  assert.equal(settings(dir), ORIGINAL);
});

test("a settings file created by setup is removed again by the revert", (t) => {
  const dir = tempDir("pi-decisions-setup-", t);
  mkdirSync(join(dir, ".claude"));
  setup(dir, "--claude-code");
  assert.ok(existsSync(join(dir, ".claude", "settings.json")));
  setup(dir, "--restore-claude-code");
  assert.equal(existsSync(join(dir, ".claude", "settings.json")), false);
});

test("--check reports the decision model, and choosing where records go again keeps it", (t) => {
  const dir = home(t);
  const config = join(dir, ".config", "pi-decisions", "config.json");
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(
    config,
    JSON.stringify({
      backend: { kind: "cwd" },
      classifier: { url: "http://127.0.0.1:1/v1", model: "example-decider" },
    }),
  );
  const check = setup(dir, "--check");
  assert.match(
    check.out,
    /Decision model: example-decider at http:\/\/127\.0\.0\.1:1\/v1, files a message at 0\.5 or more/,
  );
  assert.match(check.out, /Decision model token: none/);
  // A secrets file without a token supplies none, and --check says so.
  writeFileSync(join(dirname(config), "secrets.json"), "{}");
  assert.match(setup(dir, "--check").out, /Decision model token: none/);
  writeFileSync(join(dirname(config), "secrets.json"), JSON.stringify({ classifierToken: "t" }));
  assert.match(setup(dir, "--check").out, /Decision model token: classifierToken in .*secrets\.json/);
  // A token that cannot go in a header is reported with where it is read, and nothing of its value.
  writeFileSync(join(dirname(config), "secrets.json"), JSON.stringify({ classifierToken: "Pd3Fg\nHj5Kl7" }));
  const refused = setup(dir, "--check");
  assert.match(refused.out, /Decision model token problem: the decision model token is not usable: .*secrets\.json\./);
  assert.doesNotMatch(refused.out, /Pd3Fg|Hj5Kl7/);
  setup(dir, "--answers", answers(dir, { choice: "2", path: join(dir, "records"), claudeCode: false }));
  const kept = JSON.parse(readFileSync(config, "utf8"));
  assert.deepEqual(kept.classifier, { url: "http://127.0.0.1:1/v1", model: "example-decider" });
  assert.equal(kept.backend.kind, "folder");
  assert.equal(settings(dir), ORIGINAL, "a no leaves Claude Code alone");
});

test("the settings file keeps mode 0600 through the change, a revert after another edit, and a byte-exact revert", (t) => {
  const dir = home(t);
  const path = join(dir, ".claude", "settings.json");
  chmodSync(path, 0o600);
  const mode = () => statSync(path).mode & 0o777;
  setup(dir, "--claude-code");
  assert.equal(mode(), 0o600, "after the hooks are added");
  // Another program changes an unrelated setting, so the revert keeps that change and takes out only the hooks.
  const edited = JSON.parse(settings(dir));
  edited.model = "other";
  writeFileSync(path, JSON.stringify(edited, null, 2));
  chmodSync(path, 0o600);
  assert.equal(setup(dir, "--restore-claude-code").code, 0);
  assert.equal(mode(), 0o600, "after a revert that keeps the other change");
  assert.equal(JSON.parse(settings(dir)).model, "other");
  assert.equal(JSON.parse(settings(dir)).hooks, undefined);
  writeFileSync(path, ORIGINAL);
  chmodSync(path, 0o600);
  setup(dir, "--claude-code");
  setup(dir, "--restore-claude-code");
  assert.equal(settings(dir), ORIGINAL);
  assert.equal(mode(), 0o600, "after the byte-exact revert");
});

test("a hook of setup's that the person edited stays, the revert names it and exits non-zero", (t) => {
  const dir = home(t);
  const path = join(dir, ".claude", "settings.json");
  setup(dir, "--claude-code");
  const changed = JSON.parse(settings(dir));
  const mine = changed.hooks.UserPromptSubmit[0].hooks[0].command.replace(/^'[^']*'/, "'/my/own/node'");
  changed.hooks.UserPromptSubmit[0].hooks[0].command = mine;
  writeFileSync(path, JSON.stringify(changed, null, 2));
  const revert = setup(dir, "--restore-claude-code");
  assert.equal(revert.code, 1, revert.out);
  assert.match(
    revert.out,
    /UserPromptSubmit hook is not in .*settings\.json exactly as setup added it.*may be setup.s hook changed by hand/,
  );
  assert.ok(revert.out.includes("/my/own/node"), revert.out);
  const after = JSON.parse(settings(dir));
  assert.equal(after.hooks.UserPromptSubmit[0].hooks[0].command, mine, "the person's edit stays");
  assert.equal(after.hooks.Stop, undefined, "the unchanged hook is taken out");
});

test("every revert names the settings file it changed, by full path: restore, and uninstall", (t) => {
  const dir = home(t);
  const path = join(dir, ".claude", "settings.json");
  setup(dir, "--claude-code");
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.ok(restored.out.includes(path), restored.out);
  setup(dir, "--claude-code");
  const gone = setup(dir, "--uninstall");
  assert.equal(gone.code, 0, gone.out);
  assert.ok(gone.out.includes(path), gone.out);
});

test("a revert of a settings file setup created says where it was, by full path", (t) => {
  const dir = tempDir("pi-decisions-setup-", t);
  mkdirSync(join(dir, ".claude"));
  setup(dir, "--claude-code");
  const restored = setup(dir, "--restore-claude-code");
  assert.ok(restored.out.includes(join(dir, ".claude", "settings.json")), restored.out);
});

test("a person who declines, or reverted earlier, is told Claude Code was left unchanged and which flag adds it", (t) => {
  const dir = home(t);
  const no = setup(dir, "--answers", answers(dir, { choice: "1", claudeCode: false }));
  assert.equal(no.code, 0, no.out);
  assert.equal(settings(dir), ORIGINAL);
  assert.match(no.out, /Claude Code was left unchanged/);
  assert.match(no.out, /script\/setup --claude-code/);
  const rerun = setup(dir);
  assert.match(rerun.out, /Claude Code was left unchanged/);
  assert.match(rerun.out, /script\/setup --claude-code/);
  // After a revert the same holds, and the revert's own run does not claim nothing changed.
  setup(dir, "--claude-code");
  const reverting = setup(dir, "--restore-claude-code");
  assert.doesNotMatch(reverting.out, /left unchanged/);
  const later = setup(dir);
  assert.match(later.out, /Claude Code was left unchanged/);
});

test("a run that added the hooks does not say Claude Code was left unchanged", (t) => {
  const dir = home(t);
  const run = setup(dir, "--claude-code");
  assert.doesNotMatch(run.out, /left unchanged/);
});

test("a settings file that is not a JSON object stops setup with its path and stays as it is", async (t) => {
  const dir = home(t);
  const path = join(dir, ".claude", "settings.json");
  writeFileSync(path, "null\n");
  const child = spawn(process.execPath, [join(repo, "script", "setup.mjs"), "--claude-code"], {
    env: {
      HOME: dir,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: join(dir, ".config", "pi-decisions", "config.json"),
    },
    stdio: ["ignore", "ignore", "pipe"],
    signal: t.signal,
  });
  untilExit(t, child);
  let err = "";
  child.stderr.on("data", (chunk) => {
    err += chunk;
  });
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 1);
  assert.equal(
    err,
    `stop: Claude Code's settings file ${path} could not be read: it does not hold a JSON object. It was left as it is. Fix it, then run this again.\n`,
  );
  assert.equal(settings(dir), "null\n");
});
