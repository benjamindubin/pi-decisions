// Every command, sub-command and key a person can type, each with the one line the README's table shows. The
// extension registers its slash commands from COMMANDS, the pi-decisions command reads its options from COMMANDS, and
// the panel draws its row of key hints from KEYS. test/unit/commands-documented.test.mjs fails when an entry here is
// missing from the README's table, has an empty summary, or the README lists one that is not here.

import { msg } from "./messages.mjs";

/**
 * @typedef {{ name: string, summary: string, parent?: string, argument?: string, example?: string, value?: string,
 *   required?: boolean }} Command
 * `name` is what the person types; a word in capitals, such as TEXT or N, stands for what they type there. A
 * sub-command names its `parent`, and either the `argument` word the parent's handler compares, or an `example` of
 * what it takes. An option of the pi-decisions command names its `parent`, the `value` it takes and whether it is
 * `required`.
 */

/**
 * A text without the line breaks at its end that a terminal can add, and nothing else changed.
 * @param {unknown} text
 */
export const withoutFinalBreaks = (text) => String(text ?? "").replace(/(\r?\n)+$/, "");

/**
 * A slash command's name and the text after it, split as Pi splits a prompt before it calls a command's handler: the
 * name ends at the first space, and that one space is the separator, so every other character of the text after it,
 * spaces and tabs included, stays. The Claude Code hook splits the prompt with this, so both ends hand `wordsOf` the
 * same text. Null for a text that is not a slash command.
 * @param {string} text
 * @returns {{ name: string, args: string } | null}
 */
export const commandParts = (text) => {
  if (!text.startsWith("/")) return null;
  const space = text.indexOf(" ");
  return space === -1 ? { name: text.slice(1), args: "" } : { name: text.slice(1, space), args: text.slice(space + 1) };
};

/**
 * The person's words after a command, in Pi and in Claude Code: the text exactly as given, without the line breaks at
 * its end. Words that are only white space are no words.
 * @param {unknown} args
 */
export const wordsOf = (args) => {
  const words = withoutFinalBreaks(args);
  return words.trim() ? words : "";
};

/** @type {Command[]} */
export const COMMANDS = [
  { name: "/question", summary: msg("commands", "question") },
  {
    name: "/question N",
    parent: "/question",
    example: "2",
    summary: msg("commands", "questionNumbered"),
  },
  {
    name: "/answer TEXT",
    summary: msg("commands", "answer"),
  },
  {
    name: "/decide TEXT",
    summary: msg("commands", "decide"),
  },
  {
    name: "/decisions",
    summary: msg("commands", "decisions"),
  },
  {
    name: "/decisions retry",
    parent: "/decisions",
    argument: "retry",
    summary: msg("commands", "decisionsRetry"),
  },
  {
    name: "/decisions remove N",
    parent: "/decisions",
    example: "remove 1",
    summary: msg("commands", "decisionsRemove"),
  },
  { name: "pi-decisions --version", summary: msg("commands", "version") },
  {
    name: "pi-decisions file-transcript",
    summary: msg("commands", "fileTranscript"),
  },
  {
    name: "--transcript",
    parent: "pi-decisions file-transcript",
    value: "FILE",
    required: true,
    summary: msg("commands", "transcript"),
  },
  {
    name: "--message",
    parent: "pi-decisions file-transcript",
    value: "UUID",
    required: true,
    summary: msg("commands", "message"),
  },
  { name: "--title", parent: "pi-decisions file-transcript", value: "TEXT", summary: msg("commands", "title") },
  { name: "--project", parent: "pi-decisions file-transcript", value: "NAME", summary: msg("commands", "project") },
  {
    name: "--vault",
    parent: "pi-decisions file-transcript",
    value: "NAME",
    summary: msg("commands", "vault"),
  },
  {
    name: "--work",
    parent: "pi-decisions file-transcript",
    value: "ID",
    summary: msg("commands", "work"),
  },
  {
    name: "pi-decisions close",
    summary: msg("commands", "close"),
  },
  {
    name: "--form",
    parent: "pi-decisions close",
    value: "ID",
    required: true,
    summary: msg("commands", "closeForm"),
  },
  {
    name: "--reference",
    parent: "pi-decisions close",
    value: "TEXT",
    required: true,
    summary: msg("commands", "closeReference"),
  },
];

/** The slash commands the Claude Code hook handles; `/question` is Pi's alone, since Claude Code has no panel. */
export const CLAUDE_COMMANDS = ["/decide TEXT", "/answer TEXT", "/decisions"];

/**
 * The entry for a command, sub-command or option.
 * @param {string} name
 */
export function command(name) {
  const found = COMMANDS.find((c) => c.name === name);
  if (!found) throw new Error(`no command named ${name}`);
  return found;
}

/** The name Pi registers for a slash command: its first word, without the slash. @param {string} name */
export const registeredName = (name) => command(name).name.split(" ")[0].slice(1);

/**
 * What Pi's command menu shows for a slash command: its summary, then each of its sub-commands and what it does.
 * @param {string} name
 */
export function describe(name) {
  const subs = COMMANDS.filter((c) => c.parent === name).map((c) => `${c.name}: ${c.summary}`);
  return [command(name).summary, ...subs].join(" ");
}

/** The options of a pi-decisions command, in the order its usage line names them. @param {string} name */
export const optionsOf = (name) => COMMANDS.filter((c) => c.parent === name && c.value);

/**
 * @typedef {{ key: string, names: string[], summary: string, manyQuestions?: boolean,
 *   hints: { pick?: string, several?: string, typing?: string, answer?: string, review?: string, prompt?: string,
 *     compact?: string, compactPrompt?: string, scroll?: string } }}
 *   PanelKey
 * `key` is the key as the README writes it. `names` are the key names lib/card.mjs press() receives, or Pi's name
 * for a key the extension matches. `hints` is what the panel's key row shows for the key on a question's page
 * (`pick`, or `several` on a question that allows several choices), on the "Type your own answer" row, where the cursor
 * is (`answer`), while typing a note (`typing`), on the review page (`review`), and while Pi's prompt has the keys and
 * the panel waits drawn above it (`prompt`), with shorter hints for tiny panels (`compact`, `compactPrompt`), and
 * while scrolling (`scroll`); "{n}" stands for the number of questions. A key with `manyQuestions` is shown on a
 * question's page only when the form has more than one question. The key row lists the hints in this order.
 */

/**
 * The key that brings back a decision set aside, as Pi names it. Pi's editor also binds it to delete-word-forward,
 * which keeps working on alt+delete, and on alt+d itself whenever no decision is waiting: the key reaches the editor
 * then.
 */
export const REOPEN_KEY = "alt+d";

/**
 * The reopen key as the person's keyboard names it, for everything shown on screen: Option+D on macOS, Alt+D
 * elsewhere.
 * @param {string} [platform]
 */
export const reopenKeyLabel = (platform = process.platform) => (platform === "darwin" ? "Option+D" : "Alt+D");

/** @type {PanelKey[]} */
export const KEYS = [
  {
    key: "↑ ↓",
    names: ["up", "down"],
    hints: {
      pick: msg("keys", "move"),
      answer: msg("keys", "move"),
      prompt: msg("keys", "backToPanel"),
      compactPrompt: msg("keys", "panelCompact"),
    },
    summary:
      'Move between the rows of a question. Moving onto "Type your own answer" puts the cursor in it. ↓ from the last row, or on the review page, moves you to the prompt, and so does a click on the prompt. ↑ from a one-line prompt, or a click on the panel, moves you back. On the review page, ↑ goes back to the last question.',
  },
  {
    key: "Space",
    names: ["space"],
    hints: { several: msg("keys", "mark") },
    summary: "On a question that lets you choose several options, mark or unmark the selected option.",
  },
  {
    key: "Enter",
    names: ["enter"],
    hints: {
      pick: msg("keys", "enter"),
      several: msg("keys", "enterNext"),
      typing: msg("keys", "enterDone"),
      answer: msg("keys", "enterDone"),
      review: msg("keys", "enterSubmit"),
    },
    summary:
      "Answer with the selected row: an option, Explain, or chatting instead. While typing, finish. On the review page, submit.",
  },
  {
    key: "← →",
    names: ["left", "right"],
    manyQuestions: true,
    hints: { pick: msg("keys", "questions"), answer: msg("keys", "questions"), review: msg("keys", "back") },
    summary: "With several questions, move between them and the review page after the last one.",
  },
  {
    key: "1-9",
    names: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
    // The panel fills in the number of questions when it draws the row.
    hints: { review: msg("keys", "goToDecision", { n: "{n}" }) },
    summary: "Select the row with that number. On the review page, go back to that question.",
  },
  {
    key: "Tab",
    names: ["tab"],
    hints: { pick: msg("keys", "note"), answer: msg("keys", "note") },
    summary: "Add a note to your answer. While typing a note, stop.",
  },
  {
    key: "Esc",
    names: ["escape"],
    hints: {
      pick: msg("keys", "close"),
      typing: msg("keys", "close"),
      answer: msg("keys", "close"),
      review: msg("keys", "close"),
      compact: msg("keys", "close"),
    },
    summary:
      "Close the panel, from any row or field. Nothing is filed or sent, the agent's turn goes on, and the question waits set aside with anything you typed. While you are in the prompt, Esc is Pi's.",
  },
  {
    key: "Backspace",
    names: ["backspace"],
    hints: {},
    summary: "While typing, delete the last character.",
  },
  {
    key: "PageUp or PageDown",
    names: ["pageUp", "pageDown"],
    hints: { scroll: msg("keys", "scroll") },
    summary:
      "Scroll a tall panel up or down when it does not fit on screen. In Pi's fullscreen mode, the mouse wheel over the panel scrolls it too.",
  },
  {
    key: "Option+D or Alt+D",
    names: [REOPEN_KEY],
    hints: {},
    summary:
      "Bring back the panel set aside most recently, as you left it: Option+D on a Mac, Alt+D elsewhere. From the prompt, move back to a panel still drawn. Otherwise the prompt gets the key as usual.",
  },
];

/**
 * The panel's row of key hints, drawn from KEYS.
 * @param {"pick" | "answer" | "typing" | "review" | "prompt" | "compact" | "compactPrompt" | "scroll"} page
 * @param {{ several?: boolean, questions?: number }} [form]  whether the question allows several choices, and how
 *   many questions the form has
 */
export function keyHints(page, { several = false, questions = 1 } = {}) {
  const hints = KEYS.flatMap((k) => {
    const hint = (page === "pick" && several && k.hints.several) || k.hints[page];
    if (!hint || ((page === "pick" || page === "answer") && k.manyQuestions && questions < 2)) return [];
    return [hint.replace("{n}", String(questions))];
  });
  // On the typed-answer row every key that makes a character types it, so the row says so first.
  const last = page === "prompt" ? [PROMPT_TYPING] : page === "pick" || page === "review" ? [DOWN_TO_PROMPT] : [];
  return [...(page === "answer" ? [ANSWER_LETTERS] : []), ...hints, ...last].join(" · ");
}

/** The last hint on a question's page and the review page: ↓ past the last row moves to Pi's prompt. */
export const DOWN_TO_PROMPT = msg("keys", "downToPrompt");

/** The last hint while the prompt has the keys: what typing there does to the panel. */
export const PROMPT_TYPING = msg("keys", "promptTyping");

/** The first hint on the typed-answer row. */
export const ANSWER_LETTERS = msg("keys", "answerLetters");
