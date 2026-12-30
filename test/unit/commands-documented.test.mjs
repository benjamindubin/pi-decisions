// The README's "Use" section has one table of every command, sub-command and key a person can type, each with the one
// line lib/commands.mjs gives it. The commands come from what the extension registers with Pi and what the
// pi-decisions command parses; the keys from what the panel's press() and the extension's key matching handle. A
// command or key added to the code without a row in lib/commands.mjs, or a row without one in the README, fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import load, { REOPEN_KEY } from "../../extensions/decisions.ts";
import { innerWidth, visibleWidth } from "../../lib/card.mjs";
import { COMMANDS, KEYS, keyHints } from "../../lib/commands.mjs";
import { JUDGE_DEFAULTS, PANEL_DEFAULTS, QUIT_DEFAULTS } from "../../lib/config.mjs";
import { bus } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (/** @type {string} */ file) => readFileSync(join(repo, file), "utf8");

/**
 * The rows of the one table in the README's "Use" section, as [first cell without backticks, second cell].
 * @returns {[string, string][]}
 */
function readmeRows() {
  const readme = read("README.md");
  const start = readme.indexOf("\n## Use\n");
  assert.ok(start >= 0, "the README has a Use section");
  const end = readme.indexOf("\n## ", start + 1);
  const section = readme.slice(start, end < 0 ? undefined : end);
  const tables = section.match(/(?:^\|.*\n)+/gm) ?? [];
  assert.equal(tables.length, 1, "the Use section has one table");
  return tables[0]
    .trimEnd()
    .split("\n")
    .slice(2)
    .map((line) => {
      const cells = line.split(" | ").map((cell) => cell.replace(/^\| ?| ?\|$/g, "").trim());
      assert.equal(cells.length, 2, `two cells: ${line}`);
      return /** @type {[string, string]} */ ([cells[0].replace(/^`|`$/g, ""), cells[1]]);
    });
}

/**
 * What the README writes for each entry in lib/commands.mjs, with its one line.
 * @returns {[string, string][]}
 */
const codeRows = () => [
  ...KEYS.map((k) => /** @type {[string, string]} */ ([k.key, k.summary])),
  ...COMMANDS.map((c) => /** @type {[string, string]} */ ([c.value ? `${c.name} ${c.value}` : c.name, c.summary])),
];

/** The slash commands the extension registers with a stand-in for Pi, by name, with their handlers. */
function registered() {
  /** @type {Map<string, { description: string, handler: (args: string, ctx: unknown) => Promise<void> }>} */
  const commands = new Map();
  const events = bus();
  const pi = new Proxy(
    {
      events,
      registerCommand: (/** @type {string} */ name, /** @type {any} */ options) => commands.set(name, options),
    },
    { get: (target, key) => (key in target ? target[/** @type {keyof typeof target} */ (key)] : () => {}) },
  );
  load(/** @type {any} */ (pi));
  return commands;
}

test("every command, sub-command and key in lib/commands.mjs is a README row with its line, and nothing else is", () => {
  const readme = readmeRows();
  const code = codeRows();
  for (const [name, summary] of code) assert.ok(summary.trim(), `${name} has a one-line summary`);
  for (const [name, summary] of readme) assert.ok(summary.trim(), `the README row for ${name} says what it does`);
  const inReadme = new Map(readme);
  const inCode = new Map(code);
  for (const [name, summary] of code) {
    assert.ok(inReadme.has(name), `${name} has a row in the README's Use table`);
    assert.equal(inReadme.get(name), summary, `the README row for ${name} has the line lib/commands.mjs gives it`);
  }
  for (const [name] of readme) assert.ok(inCode.has(name), `the README row ${name} is in lib/commands.mjs`);
  assert.equal(readme.length, inReadme.size, "no row is listed twice");
});

test("every slash command the extension registers is in lib/commands.mjs, and every one there is registered", () => {
  const commands = registered();
  const slash = COMMANDS.filter((c) => c.name.startsWith("/") && !c.parent).map((c) => c.name.split(" ")[0].slice(1));
  assert.deepEqual([...commands.keys()].sort(), slash.sort());
  // Each description is the command's line, then each sub-command's name and line, all from lib/commands.mjs.
  for (const [name, { description }] of commands) {
    const own = COMMANDS.find((c) => !c.parent && c.name.split(" ")[0] === `/${name}`);
    const subs = COMMANDS.filter((c) => c.parent === own?.name).map((c) => `${c.name}: ${c.summary}`);
    assert.equal(description, [own?.summary, ...subs].join(" "), `/${name}'s description`);
  }
});

test("every sub-command in lib/commands.mjs does something other than its command alone, and none is unlisted", async () => {
  const commands = registered();
  /** @param {string} name @param {string} args */
  const said = async (name, args) => {
    /** @type {string[]} */
    const notes = [];
    const ui = { notify: (/** @type {string} */ text) => notes.push(text), setStatus: () => {} };
    await commands.get(name)?.handler(args, { ui });
    return notes.join("\n");
  };
  const subs = COMMANDS.filter((c) => c.parent?.startsWith("/"));
  assert.ok(subs.length > 0);
  for (const sub of subs) {
    const parent = String(sub.parent).split(" ")[0].slice(1);
    const args = sub.argument ?? sub.example;
    if (sub.argument) assert.equal(sub.name, `${sub.parent} ${sub.argument}`);
    assert.ok(args, `${sub.name} names its argument or an example`);
    assert.notEqual(await said(parent, String(args)), await said(parent, ""), `${sub.name} is handled`);
  }
  // A handler compares its arguments only with an argument from lib/commands.mjs, never with a string of its own.
  assert.doesNotMatch(read("extensions/decisions.ts"), /args[^\n]*===\s*["'`]/);
});

test("every option the pi-decisions command parses is in lib/commands.mjs", async () => {
  const { main } = await import("../../lib/cli.mjs");
  /** @type {string[]} */
  const errors = [];
  await main(
    ["file-transcript"],
    {},
    () => {},
    (/** @type {string} */ text) => errors.push(text),
  );
  const options = COMMANDS.filter((c) => c.parent === "pi-decisions file-transcript");
  const usage = `usage: pi-decisions file-transcript ${options
    .map((o) => (o.required ? `${o.name} ${o.value}` : `[${o.name} ${o.value}]`))
    .join(" ")}`;
  assert.deepEqual(errors, [usage]);
  // The command parses no option of its own: its options come from the table.
  assert.doesNotMatch(read("lib/cli.mjs"), /\b\w+: \{ type: "string" \}/);
});

test("every key the panel and the extension handle is in lib/commands.mjs, and every key there is handled", () => {
  const card = read("lib/card.mjs");
  const start = card.indexOf("export function press(");
  const press = card.slice(start, card.indexOf("\n}\n", start));
  const handled = new Set([...press.matchAll(/key === "([^"]+)"/g)].map((m) => m[1]));
  if (press.includes("/^[1-9]$/.test(key)")) for (let d = 1; d <= 9; d += 1) handled.add(String(d));
  const extension = read("extensions/decisions.ts");
  const from = extension.indexOf("export function keyName(");
  const keyName = extension.slice(from, extension.indexOf("\n}\n", from));
  for (const m of keyName.matchAll(/return "([^"]+)"/g)) handled.add(m[1]);
  handled.add(REOPEN_KEY);
  const listed = new Set(KEYS.flatMap((k) => k.names));
  for (const key of handled) assert.ok(listed.has(key), `the key "${key}" is in lib/commands.mjs`);
  for (const key of listed) assert.ok(handled.has(key), `the key "${key}" in lib/commands.mjs is handled`);
});

test("the key row reads the same on every kind of page", () => {
  assert.equal(keyHints("pick"), "↑↓ · Enter · Tab note · Esc close · ↓ to prompt");
  assert.equal(
    keyHints("pick", { several: true }),
    "↑↓ · Space mark · Enter next · Tab note · Esc close · ↓ to prompt",
  );
  assert.equal(keyHints("pick", { questions: 3 }), "↑↓ · Enter · ←→ · Tab note · Esc close · ↓ to prompt");
  assert.equal(
    keyHints("pick", { several: true, questions: 2 }),
    "↑↓ · Space mark · Enter next · ←→ · Tab note · Esc close · ↓ to prompt",
  );
  assert.equal(
    keyHints("answer", { questions: 2 }),
    "1-9, Space are text · ↑↓ · Enter done · ←→ · Tab note · Esc close",
  );
  assert.equal(keyHints("typing"), "Enter done · Esc close");
  assert.equal(keyHints("typing", { several: true, questions: 4 }), "Enter done · Esc close");
  assert.equal(
    keyHints("review", { questions: 3 }),
    "Enter submit · ← back · 1-3 a decision · Esc close · ↓ to prompt",
  );
  assert.equal(
    keyHints("review", { questions: 4 }),
    "Enter submit · ← back · 1-4 a decision · Esc close · ↓ to prompt",
  );
  assert.equal(keyHints("prompt"), "↑ back to the panel · it stays open while you type");
  assert.equal(keyHints("compact"), "Esc close");
  assert.equal(keyHints("compactPrompt"), "↑ panel");
  assert.equal(keyHints("scroll"), "PgUp/PgDn");
});

test("every key row fits on one row of the panel at 80 columns, with Pi's default margin", () => {
  const room = innerWidth(80, 1);
  for (const questions of [1, 2, 4])
    for (const several of [false, true])
      for (const page of /** @type {const} */ ([
        "pick",
        "answer",
        "typing",
        "review",
        "prompt",
        "compact",
        "compactPrompt",
        "scroll",
      ])) {
        const hints = keyHints(page, { several, questions });
        assert.ok(visibleWidth(hints) <= room, `${page}, ${questions} questions, several ${several}: ${hints}`);
        assert.doesNotMatch(hints, /\bL\b/, "no L key");
      }
});

test("the documented panel and decision-model settings match their code tables and defaults", () => {
  const settings = read("docs/settings.md");
  /** @type {[string, Record<string, unknown>][]} */
  const tables = [
    ["The panel", PANEL_DEFAULTS],
    ["Quitting Pi", QUIT_DEFAULTS],
    ["The decision model", JUDGE_DEFAULTS],
  ];
  for (const [heading, defaults] of tables) {
    const section = settings.split(`## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
    const entries = [...section.matchAll(/^\| `([^`]+)` \| (.+) \| `([^`]+)` \|$/gm)];
    assert.deepEqual(
      Object.fromEntries(
        entries.map(([, name, description, value]) => {
          assert.ok(description.trim(), `${name} has a description`);
          return [name, JSON.parse(value)];
        }),
      ),
      defaults,
      heading,
    );
  }
});

test("every flag script/setup accepts is in the README's Install or Uninstall section, and each named there is accepted", () => {
  const setup = read("script/setup.mjs");
  const accepted = new Set([...setup.matchAll(/args\.(?:includes|indexOf)\("(--[a-z-]+)"\)/g)].map((m) => m[1]));
  const readme = read("README.md");
  const sections = ["## Install", "## Uninstall"].map((heading) => {
    const start = readme.indexOf(`\n${heading}\n`);
    assert.ok(start >= 0, heading);
    const end = readme.indexOf("\n## ", start + 1);
    return readme.slice(start, end < 0 ? undefined : end);
  });
  const named = new Set(
    // A flag named in backticks, or on a command line in a code block.
    sections.flatMap((text) =>
      [...text.matchAll(/`(?:script\/setup )?(--[a-z-]+)[^`]*`|^script\/setup (--[a-z-]+)/gm)].map((m) => m[1] ?? m[2]),
    ),
  );
  assert.ok(accepted.size >= 5);
  assert.deepEqual([...accepted].sort(), [...named].sort());
});
