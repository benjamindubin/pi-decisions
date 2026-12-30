// Run the setup entry point with a fixture Pi and a temporary home. Package matching must be exact; settings,
// command ownership, and removal policy stay unchanged. The fixture checkout includes spaces and parentheses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";

const source = fileURLToPath(new URL("../../", import.meta.url));
const dim = (/** @type {string} */ line) => `\u001b[2m${line}\u001b[22m`;

function fixture() {
  const root = realpathSync(tempDir("pi-setup-package-"));
  const repo = join(root, "package (filtered)");
  const home = join(root, "home");
  const bin = join(root, "bin");
  for (const dir of [home, bin, join(repo, "script"), join(repo, "lib"), join(repo, "bin"), join(repo, "prompts")])
    mkdirSync(dir, { recursive: true });
  for (const path of [
    "script/setup",
    "script/setup.mjs",
    "messages.json",
    "prompts/is-decision.json",
    "prompts/agent.json",
    "prompts/claude-command-note.txt",
    "bin/pi-decisions",
  ])
    copyFileSync(join(source, path), join(repo, path));
  cpSync(join(source, "lib"), join(repo, "lib"), { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  const config = join(home, "config.json");
  // Setup's record of what it installed is its working state: under XDG_STATE_HOME, and never beside the settings
  // file, at `oldRecord`.
  const record = join(home, ".local", "state", "pi-decisions", "install.json");
  const oldRecord = join(home, "install.json");
  mkdirSync(dirname(record), { recursive: true });
  const link = join(home, ".local", "bin", "pi-decisions");
  const target = join(repo, "bin", "pi-decisions");
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
  const saved = `${JSON.stringify({ backend: { kind: "folder", path: join(home, "records") } }, null, 2)}\n`;
  writeFileSync(config, saved);
  const statePath = join(root, "state.json");
  const callsPath = join(root, "calls.jsonl");
  writeFileSync(callsPath, "");
  const state = { listing: "", installed: false, listStatus: 0, installStatus: 0, removeStatus: 0, versionStatus: 0 };
  const save = () => writeFileSync(statePath, JSON.stringify(state));
  save();
  writeFileSync(
    join(bin, "pi"),
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.FIXTURE_STATE, "utf8"));
fs.appendFileSync(process.env.FIXTURE_CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "--version") { if (state.versionStatus) process.exit(state.versionStatus); console.log("fixture-pi"); process.exit(0); }
if (args[0] === "list") {
  process.stdout.write(state.listing);
  if (state.installed) console.log("\\nUser packages:\\n  " + process.env.FIXTURE_REPO + " (filtered)\\n\\u001b[2m    " + process.env.FIXTURE_REPO + "\\u001b[22m");
  if (state.listStatus) console.error("fixture list failed");
  process.exit(state.listStatus);
}
if (!["install", "remove"].includes(args[0]) || args[1] !== process.env.FIXTURE_REPO) process.exit(90);
const status = args[0] === "install" ? state.installStatus : state.removeStatus;
if (!status) {
  state.installed = args[0] === "install";
  fs.writeFileSync(process.env.FIXTURE_STATE, JSON.stringify(state));
} else console.error("fixture " + args[0] + " failed");
process.exit(status);
`,
    { mode: 0o755 },
  );
  /** Runs setup with these variables changed; `undefined` removes one. @param {Record<string, string | undefined>} vars @param {string[]} args */
  const setupWith = (vars, ...args) => {
    const result = spawnSync("/bin/sh", [join(repo, "script", "setup"), ...args], {
      cwd: home,
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_STATE_HOME: join(home, ".local", "state"),
        PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
        PI_DECISIONS_CONFIG: config,
        FORCE_COLOR: "1",
        FIXTURE_REPO: repo,
        FIXTURE_STATE: statePath,
        FIXTURE_CALLS: callsPath,
        ...vars,
      },
      encoding: "utf8",
      input: "",
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return { code: result.status, output: result.stdout + result.stderr };
  };
  /** @param {string[]} args */
  const setup = (...args) => setupWith({}, ...args);
  const calls = () =>
    readFileSync(callsPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const mutations = () => calls().filter((/** @type {string[]} */ args) => ["install", "remove"].includes(args[0]));
  return {
    root,
    repo,
    home,
    config,
    record,
    oldRecord,
    link,
    target,
    saved,
    state,
    statePath,
    save,
    setup,
    setupWith,
    mutations,
  };
}

test("--check refuses a listed sibling whose path starts with this checkout's path", () => {
  const f = fixture();
  f.state.listing = `User packages:\n  ${f.repo}-extra\n${dim(`    ${f.repo}-extra`)}\n`;
  f.save();
  const result = f.setup("--check");
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /the Pi package is not installed/);
  assert.deepEqual(f.mutations(), [], "check never installs or removes");
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(existsSync(f.record), false);
});

test("setup installs the actual checkout when only a sibling is listed, then repeat setup leaves it alone", () => {
  const f = fixture();
  f.state.listing = `User packages:\n  ${f.repo}-extra (filtered)\n${dim(`    ${f.repo}-extra`)}\n`;
  f.save();
  const first = f.setup();
  assert.equal(first.code, 0, first.output);
  assert.deepEqual(f.mutations(), [["install", f.repo]], first.output);
  assert.equal(JSON.parse(readFileSync(f.record, "utf8")).pi, f.repo);
  assert.equal(f.setup().code, 0);
  assert.deepEqual(f.mutations(), [["install", f.repo]]);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(readlinkSync(f.link), f.target);
});

test("whole-line color, filtered sources, and exact resolved paths with spaces and parentheses are recognized", () => {
  const f = fixture();
  for (const listing of [
    `User packages:\n${dim(`  ${f.repo}`)}\n`,
    `User packages:\n${dim(`  ${f.repo} (filtered)`)}\n`,
    `User packages:\n  ../../a-different-source (filtered)\n${dim(`    ${f.repo}`)}\n`,
    `User packages:\r\n  git:github.com/example/tool (filtered)\r\n${dim(`    ${f.repo}`)}\r\n`,
  ]) {
    f.state.listing = listing;
    f.save();
    const checked = f.setup("--check");
    assert.equal(checked.code, 0, checked.output);
    assert.equal(f.setup().code, 0);
    assert.equal(JSON.parse(readFileSync(f.record, "utf8")).pi, undefined, "a pre-existing package is not owned");
  }
  assert.deepEqual(f.mutations(), []);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
});

test("an npm install of this package counts as installed, so setup adds no second copy and does not own it", () => {
  const f = fixture();
  const folder = `    ${dim("/elsewhere/node_modules/pi-decisions")}`;
  for (const source of [
    "npm:pi-decisions",
    "npm:pi-decisions@1.0.0",
    "npm:pi-decisions (filtered)",
    "npm:pi-decisions@1.0.0 (filtered)",
  ]) {
    f.state.listing = `User packages:\n  ${source}\n${folder}\n`;
    f.save();
    const checked = f.setup("--check");
    assert.equal(checked.code, 0, `${source}\n${checked.output}`);
    assert.equal(f.setup().code, 0);
    assert.equal(JSON.parse(readFileSync(f.record, "utf8")).pi, undefined, source);
    assert.equal(f.setup("--reconfigure").code, 0, source);
    assert.equal(f.setup("--uninstall", "--keep-settings").code, 0, source);
  }
  for (const source of ["npm:pi-decisions-extra", "npm:@example/pi-decisions", "npm:not-pi-decisions"]) {
    f.state.listing = `User packages:\n  ${source}\n${folder}\n`;
    f.save();
    assert.equal(f.setup("--check").code, 1, source);
  }
  assert.deepEqual(f.mutations(), []);
});

test("source lookalikes, path suffixes, and prose mentioning the checkout cannot satisfy --check", () => {
  const f = fixture();
  for (const listing of [
    `User packages:\n  npm:${f.repo}\n    /elsewhere/package\n`,
    `User packages:\n  {"source":"${f.repo}"}\n    /elsewhere/package\n`,
    `User packages:\n  ${f.repo}/child\n    ${f.repo}/child\n`,
    `User packages:\n  ${f.repo} (filtered)-extra\n    /elsewhere/package\n`,
    `User packages:\n${dim(`  ${f.repo} (filtered)`)}\n${dim(`    ${f.repo} (filtered)`)}\n`,
    `User packages:\n  ${f.repo}\n    /elsewhere/package\n`,
    `User packages:\n  ./other\n${dim(`    ${f.repo} (filtered)`)}\n`,
    `Warning: could not load ${f.repo}\n`,
  ]) {
    f.state.listing = listing;
    f.save();
    const result = f.setup("--check");
    assert.equal(result.code, 1, `${listing}\n${result.output}`);
    assert.match(result.output, /the Pi package is not installed/);
  }
  assert.deepEqual(f.mutations(), []);
});

test("a failed pi list never proves installation even when stdout names the exact checkout", () => {
  const f = fixture();
  f.state.listing = `User packages:\n  ${f.repo}\n${dim(`    ${f.repo}`)}\n`;
  f.state.listStatus = 7;
  f.save();
  const result = f.setup("--check");
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /could not be read/);
  assert.doesNotMatch(result.output, /is installed\.|is not installed/);
  assert.deepEqual(f.mutations(), []);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
});

test("failed installation claims no package ownership and preserves the saved backend", () => {
  const f = fixture();
  f.state.installStatus = 8;
  f.save();
  const result = f.setup();
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /pi install failed/);
  assert.equal(existsSync(f.record), false);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
});

test("uninstall removes only the package setup installed and keeps outputs and an independently owned link", () => {
  const f = fixture();
  assert.equal(f.setup().code, 0);
  const folder = join(f.home, "records");
  mkdirSync(folder);
  writeFileSync(join(folder, "decision.md"), "keep this decision\n");
  const result = f.setup("--uninstall", "--keep-settings");
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(f.mutations(), [
    ["install", f.repo],
    ["remove", f.repo],
  ]);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(readFileSync(join(folder, "decision.md"), "utf8"), "keep this decision\n");
  assert.equal(readlinkSync(f.link), f.target, "the link existed before setup and is not owned");
  assert.equal(existsSync(f.record), false);
});

test("uninstall never removes a package already listed before setup", () => {
  const f = fixture();
  f.state.listing = `User packages:\n${dim(`  ${f.repo} (filtered)`)}\n${dim(`    ${f.repo}`)}\n`;
  f.save();
  assert.equal(f.setup().code, 0);
  assert.equal(f.setup("--uninstall").code, 0);
  assert.deepEqual(f.mutations(), []);
  assert.equal(existsSync(f.config), false);
});

test("failed removal keeps ownership and settings when the exact package is still listed", () => {
  const f = fixture();
  f.state.installed = true;
  f.state.removeStatus = 9;
  f.save();
  const record = `${JSON.stringify({ pi: f.repo, bin: f.link, binTarget: join(f.repo, "bin", "pi-decisions") })}\n`;
  writeFileSync(f.record, record);
  const result = f.setup("--uninstall");
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /pi remove failed/);
  assert.equal(readFileSync(f.record, "utf8"), record);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(readlinkSync(f.link), f.target);
});

test("a sibling left after failed removal does not prevent cleanup of this package's owned link", () => {
  const f = fixture();
  f.state.listing = `User packages:\n  ${f.repo}-extra\n${dim(`    ${f.repo}-extra`)}\n`;
  f.state.removeStatus = 9;
  f.save();
  writeFileSync(f.record, JSON.stringify({ pi: f.repo, bin: f.link, binTarget: join(f.repo, "bin", "pi-decisions") }));
  const result = f.setup("--uninstall", "--keep-settings");
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(f.mutations(), [["remove", f.repo]], "only the recorded checkout is passed to remove");
  assert.equal(existsSync(f.record), false);
  assert.equal(existsSync(f.link), false);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(JSON.parse(readFileSync(f.statePath, "utf8")).listing, f.state.listing);
});

test("uninstall preserves a command link replaced by another program", () => {
  const f = fixture();
  writeFileSync(f.record, JSON.stringify({ bin: f.link, binTarget: join(f.repo, "bin", "pi-decisions") }));
  rmSync(f.link);
  symlinkSync(process.execPath, f.link);
  assert.equal(f.setup("--uninstall").code, 0);
  assert.equal(readlinkSync(f.link), process.execPath);
  assert.deepEqual(f.mutations(), []);
});

test("when removal fails and Pi's package list cannot be read, uninstall keeps everything and exits nonzero", () => {
  const f = fixture();
  f.state.installed = true;
  f.state.removeStatus = 9;
  f.state.listStatus = 7;
  f.save();
  const record = `${JSON.stringify({ pi: f.repo, bin: f.link, binTarget: join(f.repo, "bin", "pi-decisions") })}\n`;
  writeFileSync(f.record, record);
  const result = f.setup("--uninstall");
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /pi remove failed/);
  assert.match(result.output, /could not be read/);
  assert.doesNotMatch(result.output, /is uninstalled/);
  assert.equal(readFileSync(f.record, "utf8"), record);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(readlinkSync(f.link), f.target);
});

test("when Pi cannot be run, uninstall says the Pi package it installed may remain, keeps everything and exits nonzero", () => {
  const f = fixture();
  f.state.installed = true;
  f.state.versionStatus = 3;
  f.save();
  const record = `${JSON.stringify({ pi: f.repo, bin: f.link, binTarget: join(f.repo, "bin", "pi-decisions") })}\n`;
  writeFileSync(f.record, record);
  const result = f.setup("--uninstall");
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /Pi could not be run/);
  assert.ok(result.output.includes(f.repo), "it names the package it could not remove");
  assert.doesNotMatch(result.output, /is uninstalled/);
  assert.equal(readFileSync(f.record, "utf8"), record, "the record stays, so a later run can finish");
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
  assert.equal(readlinkSync(f.link), f.target);
  assert.deepEqual(f.mutations(), [], "nothing was removed");
});

test("setup installs nothing when Pi's package list cannot be read, and says so", () => {
  const f = fixture();
  f.state.listStatus = 7;
  f.save();
  const result = f.setup();
  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /could not be read/);
  assert.deepEqual(f.mutations(), []);
  assert.equal(existsSync(f.record), false);
  assert.equal(readFileSync(f.config, "utf8"), f.saved);
});

test("setup keeps its install record under XDG_STATE_HOME, not beside the settings", () => {
  const f = fixture();
  assert.equal(f.setup().code, 0);
  assert.ok(existsSync(f.record), "the record is working state");
  assert.ok(!existsSync(f.oldRecord), "nothing is written beside the settings");
});

test("setup reads an absolute XDG_STATE_HOME for its record, wherever it points", () => {
  const f = fixture();
  const state = join(f.root, "elsewhere", "state");
  assert.equal(f.setupWith({ XDG_STATE_HOME: state }).code, 0);
  assert.ok(existsSync(join(state, "pi-decisions", "install.json")));
  assert.ok(!existsSync(f.record), "not the fallback");
});

test("a relative XDG_STATE_HOME is not used: the record goes to ~/.local/state/pi-decisions", () => {
  const f = fixture();
  assert.equal(f.setupWith({ XDG_STATE_HOME: "relative/state" }).code, 0);
  assert.ok(existsSync(join(f.home, ".local", "state", "pi-decisions", "install.json")));
  assert.ok(!existsSync(join(f.home, "relative")));
});

for (const how of ["the same folder", "a folder reached through a symbolic link"]) {
  test(`when the settings and the state folder are ${how}, setup keeps the record it wrote, and uninstall then removes everything`, () => {
    const f = fixture();
    const real = join(f.root, "shared");
    mkdirSync(join(real, "pi-decisions"), { recursive: true });
    const state = how === "the same folder" ? real : join(f.root, "shared-link");
    if (state !== real) symlinkSync(real, state);
    const config = join(real, "pi-decisions", "config.json");
    writeFileSync(config, f.saved);
    const vars = { XDG_STATE_HOME: state, PI_DECISIONS_CONFIG: config };
    // Setup makes the command link itself this time, so the record owns it.
    rmSync(f.link);
    assert.equal(f.setupWith(vars).code, 0);
    assert.ok(existsSync(join(state, "pi-decisions", "install.json")), "the record setup just wrote is still there");
    const result = f.setupWith(vars, "--uninstall");
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(f.mutations().at(-1), ["remove", f.repo], "the Pi package is removed");
    assert.ok(!existsSync(f.link), "and the command link");
  });
}
