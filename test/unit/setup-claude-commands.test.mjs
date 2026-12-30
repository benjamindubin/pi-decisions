// script/setup and Claude Code's commands folder, in a throwaway home. Claude Code's interactive screen answers a "/name"
// it does not know with "Unknown command" before any hook runs, so with the person's yes setup also adds a command file
// for /decide, /answer and /decisions, under the same question. --check reports them; every revert takes back only the
// files setup's record says it wrote, names each file it removed or left, and removes the folder only when setup made
// it. A file already there when setup looked is the person's, whatever it holds, and is never changed or removed. A yes
// covers the files its question named: a rerun asks about a new one in a terminal and adds nothing without one.
// --forget-claude-code forgets the command files with the hooks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { COMMAND_MARK, commandFileText } from "../../lib/claude-commands.mjs";
import { tempDir } from "../helpers/fixtures.mjs";
import { TERMINAL } from "../helpers/setup-terminal.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const NAMES = ["decide", "answer", "decisions"];
const MINE = "---\ndescription: my own decide\n---\nDo what I say: $ARGUMENTS\n";

/** @param {import("node:test").TestContext} t */
function home(t) {
  const dir = tempDir("pi-decisions-commands-", t);
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, ".claude", "settings.json"), "{}\n");
  return dir;
}

/**
 * @param {string} dir
 * @param {string[]} args
 */
function setup(dir, ...args) {
  return setupWith(dir, {}, ...args);
}

/**
 * setup with more in its environment, such as the test-only step it stops at.
 * @param {string} dir
 * @param {Record<string, string>} more
 * @param {string[]} args
 */
function setupWith(dir, more, ...args) {
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
    encoding: "utf8",
    env: {
      HOME: dir,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: join(dir, ".config", "pi-decisions", "config.json"),
      ...more,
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

const commands = (/** @type {string} */ dir) => join(dir, ".claude", "commands");
const file = (/** @type {string} */ dir, /** @type {string} */ name) => join(commands(dir), `${name}.md`);

test("each command file says it comes from setup, keeps the model from invoking it, and holds none of the person's words", () => {
  for (const name of NAMES) {
    const text = commandFileText(name);
    assert.ok(text.startsWith(`---\n${COMMAND_MARK}\n`), name);
    assert.match(text, /\ndisable-model-invocation: true\n---\n/);
    assert.doesNotMatch(text, /\$ARGUMENTS|\$[0-9]/);
    assert.match(text, new RegExp(`runs /${name} in a Claude Code hook`));
  }
});

test("the note in each command file, the text a model reads when the hook did not run, comes from prompts/", () => {
  const template = readFileSync(join(repo, "prompts", "claude-command-note.txt"), "utf8");
  assert.match(template, /\{command\}/);
  for (const name of NAMES) {
    const note = template.replaceAll("{command}", `/${name}`).trimEnd();
    assert.ok(commandFileText(name).endsWith(`---\n${note}\n`), name);
  }
  assert.doesNotMatch(readFileSync(join(repo, "lib", "claude-commands.mjs"), "utf8"), /nothing was filed/);
});

test("with the person's yes, setup adds the three command files, names each, --check reports them, and the revert removes them and the folder it made", (t) => {
  const dir = home(t);
  const run = setup(dir, "--answers", answers(dir, { choice: "1", claudeCode: true }));
  assert.equal(run.code, 0, run.out);
  for (const name of NAMES) {
    assert.equal(readFileSync(file(dir, name), "utf8"), commandFileText(name));
    assert.ok(run.out.includes(file(dir, name)), `names ${name}.md`);
  }
  const check = setup(dir, "--check");
  assert.match(check.out, /Claude Code commands: \/decide, \/answer and \/decisions in .*\.claude\/commands/);
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.equal(existsSync(commands(dir)), false, "the folder setup made is gone");
  assert.deepEqual(readdirSync(join(dir, ".claude")), ["settings.json"]);
  assert.equal(readFileSync(join(dir, ".claude", "settings.json"), "utf8"), "{}\n");
});

test("a command file of the person's own is left byte for byte, and setup says so; uninstall keeps it and the folder", (t) => {
  const dir = home(t);
  mkdirSync(commands(dir));
  writeFileSync(file(dir, "decide"), MINE);
  writeFileSync(join(commands(dir), "other.md"), "other\n");
  const run = setup(dir, "--claude-code");
  assert.equal(run.code, 0, run.out);
  assert.equal(readFileSync(file(dir, "decide"), "utf8"), MINE);
  assert.ok(run.out.includes(`${file(dir, "decide")} is yours, so setup left it`), run.out);
  assert.equal(readFileSync(file(dir, "answer"), "utf8"), commandFileText("answer"));
  const check = setup(dir, "--check");
  assert.match(check.out, /Claude Code commands: \/decide, \/answer and \/decisions in/);
  const gone = setup(dir, "--uninstall");
  assert.equal(gone.code, 0, gone.out);
  assert.equal(readFileSync(file(dir, "decide"), "utf8"), MINE);
  assert.deepEqual(readdirSync(commands(dir)).sort(), ["decide.md", "other.md"]);
});

test("a command file the person changed after setup wrote it is left by the revert, which says so", (t) => {
  const dir = home(t);
  setup(dir, "--claude-code");
  writeFileSync(file(dir, "answer"), `${commandFileText("answer")}my line\n`);
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.ok(restored.out.includes(`${file(dir, "answer")} changed after setup wrote it, so it was left`), restored.out);
  assert.equal(existsSync(file(dir, "decide")), false);
  assert.deepEqual(readdirSync(commands(dir)), ["answer.md"]);
});

const recordFile = (/** @type {string} */ dir) => join(dir, ".local", "state", "pi-decisions", "install.json");
const settingsFile = (/** @type {string} */ dir) => join(dir, ".claude", "settings.json");

/**
 * Makes the install an earlier version left: the hooks in place and recorded, and nothing recorded about command files
 * and none written. Returns the settings file's text.
 * @param {string} dir
 */
function hooksOnly(dir) {
  setup(dir, "--claude-code");
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  delete recorded.claudeCommands;
  writeFileSync(recordFile(dir), JSON.stringify(recorded));
  rmSync(commands(dir), { recursive: true });
  return readFileSync(settingsFile(dir), "utf8");
}

/**
 * Runs setup in a pseudo-terminal in the throwaway home, typing each reply at its prompt, and returns what it showed.
 * Settings are saved first, so the question about Claude Code is the only one.
 * @param {string} dir
 * @param {[string, string][]} replies
 * @param {string[]} args
 */
function inTerminal(dir, replies, ...args) {
  const config = join(dir, ".config", "pi-decisions", "config.json");
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ backend: { kind: "cwd" } }));
  const r = spawnSync(
    "python3",
    ["-c", TERMINAL, JSON.stringify(replies), process.execPath, join(repo, "script", "setup.mjs"), ...args],
    {
      encoding: "utf8",
      env: {
        HOME: dir,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        PI_DECISIONS_CONFIG: config,
      },
    },
  );
  return stripVTControlCharacters(r.stdout).replace(/\r\n/g, "\n");
}

test("an unresolved hook during reinstall keeps command-file consent through the next rerun", (t) => {
  const dir = home(t);
  assert.equal(setup(dir, "--claude-code").code, 0);
  const before = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  before.claudeCommands.consented = [file(dir, "decide")];
  before.claudeCommands.files = before.claudeCommands.files.filter(
    (/** @type {any} */ saved) => saved.path === file(dir, "decide"),
  );
  for (const name of ["answer", "decisions"]) rmSync(file(dir, name));
  writeFileSync(recordFile(dir), JSON.stringify(before));
  const settings = JSON.parse(readFileSync(settingsFile(dir), "utf8"));
  settings.hooks.UserPromptSubmit[0].hooks[0].command += " --edited";
  writeFileSync(settingsFile(dir), JSON.stringify(settings));
  const unresolved = setup(dir, "--claude-code");
  assert.equal(unresolved.code, 1, unresolved.out);
  const kept = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  assert.deepEqual(kept.claudeCommands?.consented, before.claudeCommands.consented);
  assert.deepEqual(kept.claudeCommands.files, []);
  const repaired = JSON.parse(readFileSync(settingsFile(dir), "utf8"));
  delete repaired.hooks.UserPromptSubmit;
  writeFileSync(settingsFile(dir), JSON.stringify(repaired));
  const again = setup(dir);
  assert.equal(again.code, 0, again.out);
  assert.equal(readFileSync(file(dir, "decide"), "utf8"), commandFileText("decide"));
  for (const name of ["answer", "decisions"]) assert.equal(existsSync(file(dir, name)), false);
  assert.deepEqual(JSON.parse(readFileSync(recordFile(dir), "utf8")).claudeCommands.consented, [file(dir, "decide")]);
});

test("an unresolved explicit restore drops command-file consent while keeping the unresolved hook record", (t) => {
  const dir = home(t);
  assert.equal(setup(dir, "--claude-code").code, 0);
  const settings = JSON.parse(readFileSync(settingsFile(dir), "utf8"));
  settings.hooks.UserPromptSubmit[0].hooks[0].command += " --edited";
  writeFileSync(settingsFile(dir), JSON.stringify(settings));
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 1, restored.out);
  const kept = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  assert.equal(kept.claudeCommands, undefined);
  assert.ok(kept.claudeCode);
  assert.equal(existsSync(commands(dir)), false);
});

for (const installed of [false, true]) {
  test(`an answers file omitting claudeCode never prompts in a terminal (${installed ? "new command files" : "initial hooks"})`, (t) => {
    const dir = home(t);
    const before = installed ? hooksOnly(dir) : readFileSync(settingsFile(dir), "utf8");
    const path = answers(dir, { choice: "1" });
    // If setup wrongly asks, answer no so the regression fails without leaving a blocked child.
    const out = inTerminal(dir, [["[Y/n]: ", "n\n"]], "--answers", path);
    assert.doesNotMatch(out, /\[Y\/n\]:|Should Claude Code get/);
    assert.match(out, /answers file/i);
    assert.equal(readFileSync(settingsFile(dir), "utf8"), before);
    assert.equal(existsSync(commands(dir)), false);
  });
}

test("a file already there that holds exactly setup's text is the person's: install, restore and uninstall leave it", (t) => {
  const dir = home(t);
  mkdirSync(commands(dir));
  writeFileSync(file(dir, "decide"), commandFileText("decide"));
  const run = setup(dir, "--claude-code");
  assert.equal(run.code, 0, run.out);
  assert.ok(run.out.includes(`${file(dir, "decide")} is yours, so setup left it`), run.out);
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  assert.deepEqual(
    recorded.claudeCommands.files.map((/** @type {any} */ f) => f.path),
    [file(dir, "answer"), file(dir, "decisions")],
  );
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.equal(readFileSync(file(dir, "decide"), "utf8"), commandFileText("decide"));
  assert.ok(restored.out.includes(`${file(dir, "decide")} is yours, so it was left`), restored.out);
  setup(dir, "--claude-code");
  const gone = setup(dir, "--uninstall");
  assert.equal(gone.code, 0, gone.out);
  assert.deepEqual(readdirSync(commands(dir)), ["decide.md"]);
  assert.equal(readFileSync(file(dir, "decide"), "utf8"), commandFileText("decide"));
});

test("without a terminal or an answers file, a rerun over an install with only the hooks adds nothing and names what is missing", (t) => {
  const dir = home(t);
  const before = hooksOnly(dir);
  const again = setup(dir);
  assert.equal(again.code, 0, again.out);
  assert.equal(existsSync(commands(dir)), false, "no command file and no folder");
  assert.equal(readFileSync(settingsFile(dir), "utf8"), before);
  const said = [
    "No terminal to ask in, so setup added nothing to Claude Code. These command files are missing:",
    ...NAMES.map((name) => `  ${file(dir, name)}`),
    "Run script/setup --claude-code to add them.",
  ].join("\n");
  assert.ok(again.out.includes(said), again.out);
  const check = setup(dir, "--check");
  assert.equal(check.code, 1, check.out);
  for (const name of NAMES)
    assert.ok(check.out.includes(`missing: Claude Code has no command file ${file(dir, name)}`), check.out);
});

test("an answers file that says yes to Claude Code adds every command file the question names", (t) => {
  const dir = home(t);
  const before = hooksOnly(dir);
  const again = setup(dir, "--answers", answers(dir, { choice: "1", claudeCode: true }));
  assert.equal(again.code, 0, again.out);
  for (const name of NAMES) {
    assert.equal(readFileSync(file(dir, name), "utf8"), commandFileText(name));
    assert.ok(again.out.includes(`  ${file(dir, name)}`), again.out);
  }
  assert.equal(readFileSync(settingsFile(dir), "utf8"), before);
  setup(dir, "--restore-claude-code");
  assert.equal(existsSync(commands(dir)), false);
});

test("in a terminal, a rerun asks once more, naming only the command files that are new, and a yes adds them", (t) => {
  const dir = home(t);
  const before = hooksOnly(dir);
  // A yes given earlier named decide.md, and that file is in place; the other two are new to the person.
  setup(dir, "--claude-code");
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  recorded.claudeCommands.consented = [file(dir, "decide")];
  recorded.claudeCommands.files = recorded.claudeCommands.files.filter(
    (/** @type {any} */ f) => f.path === file(dir, "decide"),
  );
  writeFileSync(recordFile(dir), JSON.stringify(recorded));
  rmSync(file(dir, "answer"));
  rmSync(file(dir, "decisions"));
  const out = inTerminal(dir, [["[Y/n]: ", "\n"]]);
  const question = [
    "Setup asks 1 question. Run script/setup --reconfigure to change the answers later.",
    "",
    "1. Should Claude Code get /decide, /answer and /decisions too?",
    "   Yes changes your Claude Code settings. Setup added its hooks to this file earlier:",
    `     ${settingsFile(dir)}`,
    "   So that Claude Code's screen knows the commands, it now also adds",
    "   these files, leaving any file of yours already there:",
    `     ${file(dir, "answer")}`,
    `     ${file(dir, "decisions")}`,
    "   To undo the hooks and these files, run script/setup --restore-claude-code.",
    "Change Claude Code's settings? [Y/n]: ",
  ].join("\n");
  assert.ok(out.includes(question), out);
  for (const name of NAMES) assert.equal(readFileSync(file(dir, name), "utf8"), commandFileText(name));
  assert.equal(readFileSync(settingsFile(dir), "utf8"), before);
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.equal(existsSync(commands(dir)), false);
});

test("in a terminal, a no to the new command files adds none and leaves the hooks", (t) => {
  const dir = home(t);
  const before = hooksOnly(dir);
  const out = inTerminal(dir, [["[Y/n]: ", "n\n"]]);
  assert.ok(out.includes(`     ${file(dir, "decide")}`), out);
  assert.ok(
    out.includes("Claude Code: setup added no command files. Run script/setup --claude-code to add them."),
    out,
  );
  assert.equal(existsSync(commands(dir)), false);
  assert.equal(readFileSync(settingsFile(dir), "utf8"), before);
});

test("--forget-claude-code forgets the command files too, so restore and uninstall leave them and the settings as they are", (t) => {
  const dir = home(t);
  setup(dir, "--claude-code");
  const settings = readFileSync(settingsFile(dir), "utf8");
  const forgot = setup(dir, "--forget-claude-code");
  assert.equal(forgot.code, 0, forgot.out);
  for (const name of NAMES) assert.ok(forgot.out.includes(`  ${file(dir, name)}`), forgot.out);
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  assert.equal(recorded.claudeCommands, undefined);
  for (const step of ["--restore-claude-code", "--uninstall"]) {
    const r = setup(dir, step);
    assert.equal(r.code, 0, r.out);
    assert.equal(readFileSync(settingsFile(dir), "utf8"), settings, step);
    for (const name of NAMES)
      assert.equal(readFileSync(file(dir, name), "utf8"), commandFileText(name), `${step} ${name}`);
  }
});

test("the restore names each command file it removed and each it left, with its path", (t) => {
  const dir = home(t);
  mkdirSync(commands(dir));
  writeFileSync(file(dir, "decide"), MINE);
  setup(dir, "--claude-code");
  writeFileSync(file(dir, "answer"), `${commandFileText("answer")}my line\n`);
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  assert.ok(restored.out.includes(`Claude Code: removed ${file(dir, "decisions")}\n`), restored.out);
  assert.ok(
    restored.out.includes(`Claude Code: ${file(dir, "answer")} changed after setup wrote it, so it was left.`),
    restored.out,
  );
  assert.ok(restored.out.includes(`Claude Code: ${file(dir, "decide")} is yours, so it was left.`), restored.out);
});

test("$CLAUDE_CONFIG_DIR moves the command files with the settings", (t) => {
  const dir = home(t);
  const config = join(dir, "claude-config");
  mkdirSync(config);
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), "--claude-code"], {
    encoding: "utf8",
    env: {
      HOME: dir,
      PATH: dirname(process.execPath),
      CLAUDE_CONFIG_DIR: config,
      PI_DECISIONS_CONFIG: join(dir, ".config", "pi-decisions", "config.json"),
    },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(config, "commands", "decide.md"), "utf8"), commandFileText("decide"));
  assert.equal(existsSync(commands(dir)), false);
});

/**
 * Makes the install an earlier version left: its command files in place, holding that version's text, and recorded
 * with it. Returns that text.
 * @param {string} dir
 */
function olderCommands(dir) {
  setup(dir, "--claude-code");
  const older = `${COMMAND_MARK}\nan earlier version's text\n`;
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  for (const f of recorded.claudeCommands.files) {
    f.text = older;
    writeFileSync(f.path, older);
  }
  writeFileSync(recordFile(dir), JSON.stringify(recorded));
  return older;
}

/**
 * Checks that a restore removes every command file and the folder setup made, and leaves a clean record.
 * @param {string} dir
 */
function restoresClean(dir) {
  const restored = setup(dir, "--restore-claude-code");
  assert.equal(restored.code, 0, restored.out);
  for (const name of NAMES) assert.ok(restored.out.includes(`Claude Code: removed ${file(dir, name)}\n`), restored.out);
  assert.equal(existsSync(commands(dir)), false, "the folder setup made is gone");
  const after = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  assert.equal(after.claudeCommands, undefined, "no command file is recorded");
  assert.equal(after.claudeCode, undefined, "no hook is recorded");
  assert.equal(readFileSync(settingsFile(dir), "utf8"), "{}\n");
}

test("a write that fails while setup updates an earlier version's command files leaves the record naming the text the files hold, and restore removes them", (t) => {
  const dir = home(t);
  const older = olderCommands(dir);
  // A folder setup cannot write in makes each file's write fail.
  chmodSync(commands(dir), 0o555);
  let failed;
  try {
    failed = setup(dir, "--claude-code");
  } finally {
    chmodSync(commands(dir), 0o755);
  }
  assert.notEqual(failed.code, 0, failed.out);
  for (const name of NAMES) assert.equal(readFileSync(file(dir, name), "utf8"), older, "the file is unchanged");
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  for (const f of recorded.claudeCommands.files) assert.equal(f.text, older, "the record says the text the file holds");
  assert.deepEqual(readdirSync(commands(dir)).sort(), ["answer.md", "decide.md", "decisions.md"], "no temporary file");
  restoresClean(dir);
});

for (const step of ["commands-before-write", "commands-after-write"])
  test(`a setup stopped at ${step} while updating an earlier version's command files leaves a record restore can use`, (t) => {
    const dir = home(t);
    const older = olderCommands(dir);
    const stopped = setupWith(dir, { PI_DECISIONS_SETUP_STOP_AT: step }, "--claude-code");
    assert.equal(stopped.code, 9, stopped.out);
    const expected = step === "commands-before-write" ? older : commandFileText("decide");
    assert.equal(readFileSync(file(dir, "decide"), "utf8"), expected);
    restoresClean(dir);
  });

test("a rerun after a stopped update finishes it: the files hold this version's text and the record names only that", (t) => {
  const dir = home(t);
  olderCommands(dir);
  setupWith(dir, { PI_DECISIONS_SETUP_STOP_AT: "commands-before-write" }, "--claude-code");
  const rerun = setup(dir, "--claude-code");
  assert.equal(rerun.code, 0, rerun.out);
  const recorded = JSON.parse(readFileSync(recordFile(dir), "utf8"));
  for (const name of NAMES) {
    assert.equal(readFileSync(file(dir, name), "utf8"), commandFileText(name));
    assert.deepEqual(
      recorded.claudeCommands.files.find((/** @type {any} */ f) => f.path === file(dir, name)),
      { path: file(dir, name), text: commandFileText(name) },
    );
  }
});

test("an update says it updated the files that held setup's older text, and added the ones that were new", (t) => {
  const dir = home(t);
  olderCommands(dir);
  const updated = setup(dir, "--claude-code");
  assert.equal(updated.code, 0, updated.out);
  assert.match(updated.out, /updated these command files/);
  assert.doesNotMatch(updated.out, /added these command files/);
  for (const name of NAMES) assert.ok(updated.out.includes(file(dir, name)), updated.out);
  // One file is gone and two hold the older text: each is listed under its own sentence.
  olderCommands(dir);
  rmSync(file(dir, "answer"));
  const mixed = setup(dir, "--claude-code").out;
  const added = mixed.indexOf("added these command files");
  const updatedAt = mixed.indexOf("updated these command files");
  assert.ok(added >= 0 && updatedAt >= 0, mixed);
  const addedPart = added > updatedAt ? mixed.slice(added) : mixed.slice(added, updatedAt);
  const updatedPart = updatedAt > added ? mixed.slice(updatedAt) : mixed.slice(updatedAt, added);
  assert.ok(addedPart.includes(file(dir, "answer")) && !addedPart.includes(file(dir, "decide")), mixed);
  assert.ok(updatedPart.includes(file(dir, "decide")) && !updatedPart.includes(file(dir, "answer")), mixed);
});
