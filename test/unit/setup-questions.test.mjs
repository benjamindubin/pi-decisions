// Every way setup asks a question, in a real terminal, says first how many questions follow and how to change the
// answers later: with no settings yet (where records go, then Claude Code), and with settings saved, when the question
// about Claude Code is the only one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";
import { TERMINAL } from "../helpers/setup-terminal.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Runs setup in a terminal in a throwaway home where Claude Code is present. The path holds a folder with only a link
 * to this node, then /usr/bin and /bin for the system's own commands, so no pi or claude command of this computer's
 * is found there and setup neither installs a Pi package nor runs Claude Code.
 * @param {import("node:test").TestContext} t
 * @param {[string, string][]} replies  each prompt and what to type at it
 * @param {boolean} saved  whether settings are already saved
 */
function inTerminal(t, replies, saved) {
  const home = tempDir("pi-decisions-questions-", t);
  mkdirSync(join(home, ".claude"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const config = join(home, "config.json");
  if (saved) writeFileSync(config, JSON.stringify({ backend: { kind: "cwd" } }));
  const r = spawnSync(
    "python3",
    ["-c", TERMINAL, JSON.stringify(replies), process.execPath, join(repo, "script", "setup.mjs")],
    {
      encoding: "utf8",
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        PI_DECISIONS_CONFIG: config,
      },
    },
  );
  return r.stdout;
}

const LATER = "Run script/setup --reconfigure to change the answers later.";

test("with no settings, setup says it asks two questions and how to change the answers later", (t) => {
  const out = inTerminal(
    t,
    [
      ["Choice [1]: ", "\n"],
      ["[Y/n]: ", "n\n"],
    ],
    false,
  );
  assert.ok(out.includes(`Setup asks 2 questions. ${LATER}`), out);
});

test("with settings saved, the question about Claude Code alone says how to change the answer later", (t) => {
  const out = inTerminal(t, [["[Y/n]: ", "n\n"]], true);
  assert.ok(out.includes(`Setup asks 1 question. ${LATER}`), out);
  assert.match(out, /Should Claude Code get/);
});
