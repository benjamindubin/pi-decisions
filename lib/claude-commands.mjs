// The command files setup adds to Claude Code's commands folder, one for each command the Claude Code hook handles.
// Claude Code's interactive screen answers a typed "/name" it does not know with "Unknown command" before any hook
// runs, so each command needs a file there for the screen to know it. Once it is known, the UserPromptSubmit hook
// receives the prompt as typed and blocks it, so the file's text is never sent. `claude -p` passes an unknown command
// to the hook as it is, so the files change nothing there.
//
// The rule setup keeps (script/setup.mjs, `installCommands` and `revertCommands`):
//   1. A file is written only where no file is, and only when the person's yes covered it: the question they said yes to
//      named it. A file already there is the person's, whatever it holds, and is left as it is; the command still
//      reaches the hook, since Claude Code then knows it from that file.
//   2. Setup's install record names each file before it is written, with the exact text, and whether setup made the
//      folder. Setup owns a file only when this record says setup wrote it. The record matches what setup really wrote
//      at every moment: rewriting its own file with a newer version's text, setup records the new text beside the old
//      (`previous`) before the write, drops the old once the write has succeeded, and records the old alone when the
//      write fails. A file holding either recorded text is setup's.
//   3. A revert removes a recorded file only while it holds exactly a recorded text, and the folder only when setup
//      made it and it is empty. A file changed since is the person's now and is left. The revert names each file it
//      removed and each it left.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeFolder } from "./claude-settings.mjs";
import { CLAUDE_COMMANDS, command, registeredName } from "./commands.mjs";
import { msg } from "./messages.mjs";

/** Marks a command file as written by setup, for a person reading it. Setup's decisions read the record, not this. */
export const COMMAND_MARK = "# Written by pi-decisions script/setup; script/setup --restore-claude-code removes it.";

/** What Claude Code's command menu shows after each command's name. */
const HINTS = /** @type {Record<string, string>} */ ({
  decide: msg("claude", "textHint"),
  answer: msg("claude", "textHint"),
  decisions: msg("claude", "decisionsHint"),
});

/**
 * The note each command file ends with, the only text of it a model can read: the package's model-facing texts live in
 * prompts/. `{command}` stands for the command, slash included.
 */
const NOTE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "prompts", "claude-command-note.txt"),
  "utf8",
).trimEnd();

/** Claude Code's user commands folder: $CLAUDE_CONFIG_DIR/commands, otherwise ~/.claude/commands. */
export const claudeCommandsFolder = (env = process.env) => join(claudeFolder(env), "commands");

/**
 * The text of one command file. The hook blocks the prompt before Claude Code sends this text, so a model reads it only
 * when the hook did not run at all.
 * @param {string} name  the command's name without the slash
 */
export function commandFileText(name) {
  const entry = CLAUDE_COMMANDS.find((c) => registeredName(c) === name);
  if (!entry) throw new Error(`no Claude Code command named ${name}`);
  return [
    "---",
    COMMAND_MARK,
    `description: ${JSON.stringify(msg("claude", "commandDescription", { summary: command(entry).summary }))}`,
    `argument-hint: ${JSON.stringify(HINTS[name])}`,
    "disable-model-invocation: true",
    "---",
    NOTE.replaceAll("{command}", `/${name}`),
    "",
  ].join("\n");
}

/**
 * Each command file setup adds: the command's name, its path and its text.
 * @param {Record<string, string | undefined>} [env]
 */
export const commandFiles = (env = process.env) =>
  CLAUDE_COMMANDS.map((c) => {
    const name = registeredName(c);
    return { name, path: join(claudeCommandsFolder(env), `${name}.md`), text: commandFileText(name) };
  });
