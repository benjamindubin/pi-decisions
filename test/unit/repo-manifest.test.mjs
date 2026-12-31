import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import load from "../../extensions/decisions.ts";
import { COMMANDS, optionsOf } from "../../lib/commands.mjs";
import { bus, emptySession } from "../helpers/fixtures.mjs";

const manifest = JSON.parse(readFileSync(new URL("../../repo.json", import.meta.url), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

/**
 * @param {any} doc
 * @returns {string[]}
 */
function deriveManifestKeys(doc) {
  const repo = doc.name;
  /** @type {string[]} */
  const keys = [];
  const seen = new Set();
  /** @param {unknown[]} tuple */
  const record = (tuple) => {
    const key = JSON.stringify(tuple);
    assert.ok(!seen.has(key), `duplicate structured capability key: ${key}`);
    seen.add(key);
    keys.push(key);
  };
  for (const cmd of doc.commands ?? []) {
    record(["cli", repo, cmd.name]);
    for (const opt of cmd.options ?? []) {
      record(["cli-option", repo, cmd.name, [], opt]);
    }
    /** @type {{ path: string[], node: any }[]} */
    const stack = [...(cmd.subcommands ?? [])].reverse().map((sub) => ({ path: [sub.name], node: sub }));
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      const { path, node } = current;
      record(["cli-subcommand", repo, cmd.name, path]);
      for (const opt of node.options ?? []) {
        record(["cli-option", repo, cmd.name, path, opt]);
      }
      for (const child of [...(node.subcommands ?? [])].reverse()) {
        stack.push({ path: [...path, child.name], node: child });
      }
    }
  }
  for (const tool of doc.pi_tools ?? []) {
    record(["pi-tool", repo, tool.name]);
  }
  for (const slash of doc.slash_commands ?? []) {
    record(["slash-command", repo, slash.name]);
  }
  return keys.sort();
}

/**
 * @param {any} doc
 * @param {string[]} expectedKeys
 */
function assertManifestMatchesCode(doc, expectedKeys) {
  const actualKeys = deriveManifestKeys(doc);
  const actualSet = new Set(actualKeys);
  const expectedSet = new Set(expectedKeys);
  const missing = expectedKeys.filter((k) => !actualSet.has(k));
  const extra = actualKeys.filter((k) => !expectedSet.has(k));
  assert.equal(
    missing.length === 0 && extra.length === 0,
    true,
    `repo.json structured keys drifted from code: missing=[${missing.join(", ")}] extra=[${extra.join(", ")}]`,
  );
}

function deriveCodeKeys() {
  /** @type {string[]} */
  const keys = [];
  for (const binName of Object.keys(pkg.bin ?? {})) {
    keys.push(JSON.stringify(["cli", manifest.name, binName]));
    for (const opt of optionsOf(binName)) {
      keys.push(JSON.stringify(["cli-option", manifest.name, binName, [], opt.name]));
    }
    for (const entry of COMMANDS) {
      if (entry.parent || !entry.name.startsWith(`${binName} `)) continue;
      const subName = entry.name.slice(binName.length + 1);
      keys.push(JSON.stringify(["cli-subcommand", manifest.name, binName, [subName]]));
      for (const opt of optionsOf(entry.name)) {
        keys.push(JSON.stringify(["cli-option", manifest.name, binName, [subName], opt.name]));
      }
    }
  }
  const events = bus();
  /** @type {any} */
  let startSession;
  const pi = new Proxy(
    {
      events,
      registerTool: (/** @type {any} */ tool) => {
        keys.push(JSON.stringify(["pi-tool", manifest.name, tool.name]));
      },
      getAllTools: () => [],
      getActiveTools: () => [],
      on: (/** @type {string} */ name, /** @type {any} */ handler) => {
        if (name === "session_start") startSession = handler;
      },
      registerCommand: (/** @type {string} */ name) => {
        keys.push(JSON.stringify(["slash-command", manifest.name, `/${name}`]));
      },
    },
    { get: (target, key) => (key in target ? target[/** @type {keyof typeof target} */ (key)] : () => {}) },
  );
  load(/** @type {any} */ (pi));
  startSession({}, emptySession());
  return keys.sort();
}

test("repo.json structured capability keys match pi-decisions CLI and extension", () => {
  const expected = deriveCodeKeys();
  assertManifestMatchesCode(manifest, expected);
});

test("manifest drift check fails when a CLI option, Pi tool, or slash command is omitted", () => {
  const expected = deriveCodeKeys();
  const missingOpt = structuredClone(manifest);
  missingOpt.commands[0].subcommands[0].options = missingOpt.commands[0].subcommands[0].options.filter(
    (/** @type {string} */ opt) => opt !== "--transcript",
  );
  assert.throws(
    () => assertManifestMatchesCode(missingOpt, expected),
    (err) =>
      err instanceof Error &&
      err.message.includes('["cli-option","pi-decisions","pi-decisions",["file-transcript"],"--transcript"]'),
  );
  const missingTool = structuredClone(manifest);
  missingTool.pi_tools = missingTool.pi_tools.filter((/** @type {any} */ tool) => tool.name !== "decision_close");
  assert.throws(
    () => assertManifestMatchesCode(missingTool, expected),
    (err) => err instanceof Error && err.message.includes('["pi-tool","pi-decisions","decision_close"]'),
  );
  const missingSlash = structuredClone(manifest);
  missingSlash.slash_commands = missingSlash.slash_commands.filter(
    (/** @type {any} */ cmd) => cmd.name !== "/decisions",
  );
  assert.throws(
    () => assertManifestMatchesCode(missingSlash, expected),
    (err) => err instanceof Error && err.message.includes('["slash-command","pi-decisions","/decisions"]'),
  );
});
