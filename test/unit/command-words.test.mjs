// The words after /decide and /answer, typed with leading spaces or tabs, are recorded with the same bytes in Pi and in
// Claude Code. Pi's side gets the text after the command's name as Pi's own command parsing gives it to the handler;
// Claude Code's side gets the whole prompt in the hook's event.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stateFolder, take } from "../../lib/claude-hook.mjs";
import { commandParts } from "../../lib/commands.mjs";
import { quote } from "../../lib/record.mjs";
import { STORAGE, tempDir } from "../helpers/fixtures.mjs";
import { ask, ESC, instance, records, settle } from "../helpers/pi-session.mjs";

const HOOK = join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "lib", "claude-hook.mjs");

/** Typed prompts, each with the words that must be recorded. */
const CASES = [
  { typed: "   keep this", words: "  keep this" },
  { typed: " \tkeep this", words: "\tkeep this" },
  { typed: " \t  keep\tthis  ", words: "\t  keep\tthis  " },
];

/**
 * What Pi records for a typed prompt: its own parsing splits off the command's name at the first space.
 * @param {"decide" | "answer"} name
 * @param {string} typed  the text after the command's name, its separator included
 */
async function inPi(name, typed) {
  const parts = commandParts(`/${name}${typed}`);
  assert.equal(parts?.name, name);
  const f = instance();
  if (name === "answer") {
    ask(f, { questions: [STORAGE] });
    await f.type([ESC]);
    await settle();
  }
  await f.run(name, parts?.args ?? "");
  const [record] = records(f.s);
  return { record, note: String(f.messages.at(-1)?.message?.content ?? "") };
}

/**
 * What Claude Code records for the same prompt, run through the hook as Claude Code runs it.
 * @param {import("node:test").TestContext} t
 * @param {"decide" | "answer"} name
 * @param {string} typed
 */
function inClaude(t, name, typed) {
  const dir = tempDir("pi-decisions-words-", t);
  const records = join(dir, "records");
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: records } }));
  const transcript = join(dir, "session.jsonl");
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: "assistant", uuid: "a-1", message: { content: [{ type: "text", text: "Which?" }] } })}\n`,
  );
  const env = { ...process.env, PI_DECISIONS_CONFIG: config, XDG_STATE_HOME: join(dir, "state") };
  const event = {
    session_id: "s-1",
    transcript_path: transcript,
    cwd: dir,
    prompt_id: "p-1",
    prompt: `/${name}${typed}`,
  };
  execFileSync(process.execPath, [HOOK, "user-prompt-submit"], { input: JSON.stringify(event), env });
  const [file] = readdirSync(records).filter((n) => n.endsWith(".md"));
  return {
    record: readFileSync(join(records, file), "utf8"),
    note: take(stateFolder("s-1", env), "agent").join("\n"),
  };
}

for (const name of /** @type {const} */ (["decide", "answer"])) {
  for (const { typed, words } of CASES) {
    test(`/${name}${JSON.stringify(typed).slice(1, -1)} records the same bytes in Pi and in Claude Code`, async (t) => {
      const pi = await inPi(name, typed);
      const claude = inClaude(t, name, typed);
      for (const [end, got] of /** @type {const} */ ([
        ["Pi", pi],
        ["Claude Code", claude],
      ])) {
        assert.ok(got.record.includes(`\n${quote(words)}\n`), `${end} records ${JSON.stringify(words)}`);
        assert.ok(got.note.includes(JSON.stringify(words)), `${end} tells the agent ${JSON.stringify(words)}`);
      }
    });
  }
}

test("a command's name ends at the first space, as in Pi: a tab after it makes no command", () => {
  assert.deepEqual(commandParts("/decide  keep"), { name: "decide", args: " keep" });
  assert.deepEqual(commandParts("/decide"), { name: "decide", args: "" });
  assert.equal(commandParts("/decide\tkeep")?.name, "decide\tkeep");
  assert.equal(commandParts("keep"), null);
});
