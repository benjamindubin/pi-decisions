// How setup takes its hooks back out of Claude Code's settings file, as a table: each state the file can be in after
// setup changed it, through each way a revert happens. The install record, written before the file is touched,
// identifies setup's hooks; the marker comment decides nothing. A revert gives back the earlier bytes when the file is
// exactly what setup wrote, and otherwise removes only the hooks still exactly as written, by text edits. Whatever it
// had to leave, it names, and exits 1, keeping its record. The file keeps mode 0600 throughout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { plannedChange } from "../../lib/claude-settings.mjs";
import { tempDir } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ORIGINAL =
  '{\n  "model": "example",\n  "hooks": {\n    "Stop": [\n      { "hooks": [{ "type": "command", "command": "say done" }] }\n    ]\n  }\n}\n';

/**
 * @param {string} dir
 * @param {string[]} args
 * @param {Record<string, string>} [extra]
 */
function setup(dir, args, extra = {}) {
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
    encoding: "utf8",
    env: {
      HOME: dir,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: join(dir, ".config", "pi-decisions", "config.json"),
      ...extra,
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const settingsPath = (/** @type {string} */ dir) => join(dir, ".claude", "settings.json");
const read = (/** @type {string} */ dir) => readFileSync(settingsPath(dir), "utf8");
const parsed = (/** @type {string} */ dir) => JSON.parse(read(dir));
const recordOf = (/** @type {string} */ dir) => {
  const path = join(dir, ".local", "state", "pi-decisions", "install.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
};
/** What a revert says about a recorded group it could not decide was setup's or deleted. */
const UNRESOLVED = /may be setup's hook changed by hand/;
/**
 * Rewrites the settings file through its parsed settings.
 * @param {string} dir
 * @param {(settings: any) => void} edit
 */
const rewrite = (dir, edit) => {
  const settings = parsed(dir);
  edit(settings);
  writeFileSync(settingsPath(dir), `${JSON.stringify(settings, null, 2)}\n`);
};
/** A hook group of the person's own. */
const THEIRS = { hooks: [{ type: "command", command: "say hello" }] };
/**
 * A state in which setup's UserPromptSubmit group is no longer there exactly and something that may be it is: the
 * revert takes back the Stop group, leaves the rest, names it, exits 1 and keeps the record, on every path.
 * @param {string} name
 * @param {(dir: string) => void} change
 * @param {string} shown  text the revert shows from the group that is there now
 * @returns {State}
 */
const unresolved = (name, change, shown) => ({
  name,
  change,
  revert: {
    code: 1,
    kept: true,
    check: (dir, out) => {
      assert.match(out, UNRESOLVED);
      assert.match(
        out,
        /remove it by hand[\s\S]*script\/setup --forget-claude-code/,
        "the way out comes after removing by hand",
      );
      assert.ok(out.includes(shown), out);
      assert.equal(ourCommand(parsed(dir), "Stop"), undefined, "the unchanged hook goes");
    },
  },
  rerun: { code: 1, check: (_dir, out) => assert.match(out, UNRESOLVED) },
});
const ourCommand = (/** @type {any} */ settings, /** @type {string} */ event) =>
  (settings.hooks?.[event] ?? [])
    .flatMap((/** @type {any} */ g) => g.hooks)
    .find((/** @type {any} */ h) => h.command.includes("claude-hook.mjs"))?.command;

/**
 * A state of the settings file after setup, made from the file setup wrote.
 * @typedef {{ name: string, stopAt?: string, change?: (dir: string) => void,
 *   revert: { code: number, bytes?: "original" | "unchanged", check?: (dir: string, out: string) => void, kept: boolean },
 *   rerun: { code: number, check?: (dir: string, out: string) => void } }} State
 */

/** @type {State[]} */
const STATES = [
  {
    name: "untouched",
    revert: { code: 0, bytes: "original", kept: false },
    rerun: { code: 0, check: (_dir, out) => assert.match(out, /already in place/) },
  },
  {
    name: "another key edited",
    change: (dir) => writeFileSync(settingsPath(dir), read(dir).replace('"model": "example"', '"model": "other"')),
    revert: {
      code: 0,
      kept: false,
      check: (dir) => assert.equal(read(dir), ORIGINAL.replace('"model": "example"', '"model": "other"')),
    },
    rerun: { code: 0 },
  },
  {
    name: "indentation and key order changed by the person",
    change: (dir) => {
      const { hooks, ...rest } = parsed(dir);
      writeFileSync(settingsPath(dir), `${JSON.stringify({ hooks, ...rest }, null, 4)}\n`);
    },
    revert: {
      code: 0,
      kept: false,
      check: (dir) => {
        assert.deepEqual(parsed(dir), JSON.parse(ORIGINAL));
        assert.match(read(dir), /^\{\n {4}"hooks"/, "the person's indentation and key order stay");
      },
    },
    rerun: { code: 0 },
  },
  {
    name: "setup's hook edited, keeping its comment",
    change: (dir) =>
      writeFileSync(settingsPath(dir), read(dir).replace(/'[^']*node' (?=[^\n]*user-prompt-submit)/, "'/my/node' ")),
    revert: {
      code: 1,
      kept: true,
      check: (dir, out) => {
        assert.match(out, UNRESOLVED);
        assert.ok(out.includes("/my/node"), out);
        assert.ok(ourCommand(parsed(dir), "UserPromptSubmit")?.includes("/my/node"), "the edit stays");
        assert.equal(ourCommand(parsed(dir), "Stop"), undefined, "the unchanged hook goes");
      },
    },
    rerun: { code: 1, check: (_dir, out) => assert.match(out, UNRESOLVED) },
  },
  {
    name: "setup's hook edited, with its comment removed",
    change: (dir) =>
      writeFileSync(settingsPath(dir), read(dir).replace(/ user-prompt-submit # pi-decisions/, " user-prompt-submit")),
    revert: {
      code: 1,
      kept: true,
      check: (dir, out) => {
        assert.match(out, UNRESOLVED);
        assert.ok(ourCommand(parsed(dir), "UserPromptSubmit")?.endsWith("user-prompt-submit"), "the edit stays");
        assert.equal(ourCommand(parsed(dir), "Stop"), undefined);
      },
    },
    rerun: { code: 1, check: (_dir, out) => assert.match(out, UNRESOLVED) },
  },
  {
    name: "setup's hook deleted by the person",
    change: (dir) => {
      const settings = parsed(dir);
      settings.hooks.UserPromptSubmit = [];
      writeFileSync(settingsPath(dir), `${JSON.stringify(settings, null, 2)}\n`);
    },
    revert: {
      code: 0,
      kept: false,
      check: (dir, out) => {
        assert.match(out, /no longer there/);
        assert.deepEqual(parsed(dir), JSON.parse(ORIGINAL));
      },
    },
    rerun: { code: 0, check: (dir) => assert.ok(ourCommand(parsed(dir), "UserPromptSubmit"), "added again") },
  },
  unresolved(
    "setup's hook with its script path changed",
    (dir) =>
      writeFileSync(
        settingsPath(dir),
        read(dir).replace(/'[^']*claude-hook\.mjs' user/, "'/elsewhere/claude-hook.mjs' user"),
      ),
    "/elsewhere/claude-hook.mjs",
  ),
  unresolved(
    "setup's hook with its action argument changed",
    (dir) => writeFileSync(settingsPath(dir), read(dir).replace(" user-prompt-submit ", " another-action ")),
    "another-action",
  ),
  unresolved(
    "setup's hook with its whole command replaced",
    (dir) =>
      rewrite(dir, (s) => {
        s.hooks.UserPromptSubmit[0].hooks[0].command = "echo replaced";
      }),
    "echo replaced",
  ),
  unresolved(
    "setup's hook moved to another event",
    (dir) =>
      rewrite(dir, (s) => {
        s.hooks.PreToolUse = s.hooks.UserPromptSubmit;
        s.hooks.UserPromptSubmit = [];
      }),
    "PreToolUse",
  ),
  unresolved(
    "setup's hook moved to another event with its command changed",
    (dir) =>
      rewrite(dir, (s) => {
        s.hooks.PreToolUse = s.hooks.UserPromptSubmit;
        s.hooks.PreToolUse[0].hooks[0].command = "echo moved";
        s.hooks.UserPromptSubmit = [];
      }),
    "echo moved",
  ),
  unresolved(
    "setup's hook deleted and a hook of the person's own added in its event",
    (dir) =>
      rewrite(dir, (s) => {
        s.hooks.UserPromptSubmit = [THEIRS];
      }),
    "say hello",
  ),
  {
    name: "a hook of the person's own added beside setup's untouched one",
    change: (dir) =>
      rewrite(dir, (s) => {
        s.hooks.UserPromptSubmit.push(THEIRS);
      }),
    revert: {
      code: 0,
      kept: false,
      check: (dir, out) => {
        assert.doesNotMatch(out, UNRESOLVED);
        const expected = JSON.parse(ORIGINAL);
        expected.hooks.UserPromptSubmit = [THEIRS];
        assert.deepEqual(parsed(dir), expected, "only setup's groups go; the person's own stays");
      },
    },
    rerun: { code: 0, check: (_dir, out) => assert.doesNotMatch(out, UNRESOLVED) },
  },
  {
    name: "setup stopped after its record and before the write",
    stopAt: "before-write",
    revert: { code: 0, bytes: "unchanged", kept: false },
    rerun: { code: 0, check: (dir) => assert.ok(ourCommand(parsed(dir), "UserPromptSubmit"), "added by the rerun") },
  },
  {
    name: "setup stopped after the write and before installing the Pi package",
    stopAt: "after-write",
    revert: { code: 0, bytes: "original", kept: false },
    rerun: { code: 0 },
  },
];

const PATHS = /** @type {const} */ ([
  "--restore-claude-code",
  "--uninstall",
  "an answers file with claudeCode false",
  "a setup rerun",
]);

/**
 * A throwaway home with the settings file at mode 0600, setup's hooks added, and the state applied.
 * @param {import("node:test").TestContext} t
 * @param {State} state
 */
function prepared(t, state) {
  const dir = tempDir("pi-decisions-revert-", t);
  mkdirSync(join(dir, ".claude"));
  writeFileSync(settingsPath(dir), ORIGINAL);
  chmodSync(settingsPath(dir), 0o600);
  const added = setup(dir, ["--claude-code"], state.stopAt ? { PI_DECISIONS_SETUP_STOP_AT: state.stopAt } : {});
  if (!state.stopAt) assert.equal(added.code, 0, added.out);
  state.change?.(dir);
  chmodSync(settingsPath(dir), 0o600);
  return dir;
}

for (const state of STATES)
  for (const path of PATHS)
    test(`${state.name}, through ${path}`, (t) => {
      const dir = prepared(t, state);
      const before = read(dir);
      let run;
      if (path === "an answers file with claudeCode false") {
        const answers = join(dir, "answers.json");
        writeFileSync(answers, JSON.stringify({ choice: "1", claudeCode: false }));
        run = setup(dir, ["--answers", answers]);
      } else if (path === "a setup rerun") run = setup(dir, []);
      else run = setup(dir, [path]);
      assert.equal(statSync(settingsPath(dir)).mode & 0o777, 0o600, "the file keeps mode 0600");
      if (path === "a setup rerun") {
        assert.equal(run.code, state.rerun.code, run.out);
        state.rerun.check?.(dir, run.out);
        return;
      }
      assert.equal(run.code, state.revert.code, run.out);
      if (state.revert.bytes === "original") assert.equal(read(dir), ORIGINAL, "the earlier bytes, exactly");
      if (state.revert.bytes === "unchanged") assert.equal(read(dir), before);
      state.revert.check?.(dir, run.out);
      assert.equal(
        Boolean(recordOf(dir).claudeCode),
        state.revert.kept,
        "the record stays only while something was left",
      );
    });

test("an install record in another shape stops every path with its name, and nothing is changed or lost", (t) => {
  const command = { type: "command", command: "echo # pi-decisions" };
  const shapes = {
    "no entries": { original: ORIGINAL, commands: [command.command] },
    "an entry without its group": { entries: [{ event: "Stop", group: null }] },
    // Taking this one back would delete the person's settings file as one that setup made.
    "no word on whether the file was there": {
      ...plannedChange("", ORIGINAL, "/node", "/hook.mjs"),
      written: ORIGINAL,
      hadFile: undefined,
    },
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const dir = tempDir("pi-decisions-shape-", t);
    mkdirSync(join(dir, ".claude"));
    writeFileSync(settingsPath(dir), ORIGINAL);
    const record = JSON.stringify({ claudeCode: { hadFile: true, ...shape, path: settingsPath(dir) } });
    const path = join(dir, ".local", "state", "pi-decisions", "install.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, record);
    const all = [
      [],
      ["--check"],
      ["--claude-code"],
      ["--restore-claude-code"],
      ["--uninstall"],
      ["--forget-claude-code"],
    ];
    for (const args of all) {
      const run = setup(dir, args);
      const what = `${name}: ${args}`;
      assert.equal(run.code, 1, `${what}\n${run.out}`);
      assert.match(run.out, /install\.json could not be read: its record of the change to Claude Code/, what);
      assert.equal(readFileSync(path, "utf8"), record, what);
      assert.equal(read(dir), ORIGINAL, what);
      assert.deepEqual(readdirSync(join(dir, ".claude")), ["settings.json"], what);
    }
  }
});

test("--forget-claude-code drops the record of edited hooks, names each, and leaves the settings file as it is", (t) => {
  const dir = prepared(t, { name: "edited", revert: { code: 0, kept: true }, rerun: { code: 0 } });
  writeFileSync(settingsPath(dir), read(dir).replace(" user-prompt-submit ", " another-action "));
  chmodSync(settingsPath(dir), 0o600);
  const before = read(dir);
  const recorded = recordOf(dir).claudeCode.entries;
  const run = setup(dir, ["--forget-claude-code"]);
  assert.equal(run.code, 0, run.out);
  assert.equal(read(dir), before, "the settings file's bytes are unchanged");
  assert.equal(statSync(settingsPath(dir)).mode & 0o777, 0o600, "and its mode");
  for (const entry of recorded) assert.ok(run.out.includes(`${entry.event}: ${JSON.stringify(entry.group)}`), run.out);
  assert.ok(run.out.includes(`must now be removed by hand from ${settingsPath(dir)}`), run.out);
  assert.equal(recordOf(dir).claudeCode, undefined, "the record is gone");
  const restore = setup(dir, ["--restore-claude-code"]);
  assert.equal(restore.code, 0, restore.out);
  assert.equal(read(dir), before, "a later restore changes nothing");
});

test("--forget-claude-code with no record says so and exits 0", (t) => {
  const dir = tempDir("pi-decisions-forget-", t);
  const run = setup(dir, ["--forget-claude-code"]);
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /no record of a change to Claude Code's settings, so there is nothing to forget/);
});
