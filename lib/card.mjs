// The question panel and the answer card, as lines of text, and the keys that drive the panel. Both are action cards:
// a frame with the label in the top-left corner of the border, a title row with a sign,
// and the rest inside. The label, and everything else drawn in the package's color, takes that color from
// packageColor. These are plain functions of their inputs, so tests draw them on a fixed-width grid.
import { visibleWidth as cellWidth, truncateToWidth } from "@earendil-works/pi-tui";
import { activityColor } from "./activity.mjs";
import { changeLine } from "./changes.mjs";
import { keyHints, reopenKeyLabel } from "./commands.mjs";
import { msg } from "./messages.mjs";
import { closedHow } from "./replies.mjs";
import { frameToken, labelColor } from "./vendor/card-colors.mjs";

const PACKAGE = "pi-decisions";
/** The package's own color on a theme that names none for it (activity.pi-decisions): white. */
const OWN_COLOR = "#FFFFFF";
/** The package's own color on a light theme, where white cannot be read: black. */
const LIGHT_COLOR = "#000000";
const QUESTION_LABEL = msg("card", "label");
export const ANSWER_LABEL = msg("card", "label");
export const TYPE_ROW = msg("card", "typeRow");
export const EXPLAIN_ROW = msg("card", "explainRow");
export const CHAT_ROW = msg("card", "chatRow");

/**
 * The width of text in terminal cells, with color codes removed: a wide character, such as CJK or most emoji, is two.
 * @param {string} text
 */
export function visibleWidth(text) {
  return cellWidth(String(text));
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what these find
const CONTROL_CHAR = /[\u0000-\u001f\u007f-\u009f]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this finds
const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the theme's color codes are the only escapes a row may hold
const COLOR_CODE = /\u001b\[[0-9;:]*m/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: splits a row into color codes and the text between them
const COLOR_SPLIT = /(\u001b\[[0-9;:]*m)/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: one whole color code
const COLOR_ONLY = /^\u001b\[[0-9;:]*m$/;

/**
 * Field text made safe for a row, once. A CRLF becomes one line break; then a lone carriage return and a tab become
 * spaces, and every other control character, the escape that starts a terminal sequence included, becomes the mark
 * "\uFFFD", so text from a person or a model can neither color nor move anything on the screen. `lines` holds the text
 * line by line; `text` is the same on one line, with spaces for the line breaks; `width` is its width in terminal cells.
 * The drawing code measures and splits only these, never the raw field.
 */
export class Plain {
  /** @param {unknown} raw */
  constructor(raw) {
    const text = String(raw ?? "")
      .replace(/\r\n/g, "\n")
      .replace(/[\r\t]/g, " ")
      .replace(CONTROL_CHAR, (ch) => (ch === "\n" ? ch : "\uFFFD"));
    /** @type {string[]} */
    this.lines = text.split("\n");
    this.text = this.lines.join(" ");
    this.width = cellWidth(this.text);
    this.multiLine = this.lines.length > 1;
  }
}

/**
 * The text as Plain; text that already is Plain is returned as it is.
 * @param {unknown} raw
 */
export const plain = (raw) => (raw instanceof Plain ? raw : new Plain(raw));

/**
 * The width of a row already built from plain text and the theme's color codes.
 * @param {string} row
 */
const rowWidth = (row) => visibleWidth(row);

/**
 * The one check on every row this module hands to Pi: a row is one line of text whose only escape sequences are the
 * theme's color codes. A row that breaks this is a fault in this module. With PI_DECISIONS_STRICT_ROWS=1, as the
 * tests run, it throws; otherwise the row is drawn with its control characters replaced, so Pi's screen stays whole.
 * @template {string[]} T
 * @param {T} rows
 * @param {number} width
 * @returns {T}
 */
export function checkedRows(rows, width) {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!HAS_CONTROL.test(row.replace(COLOR_CODE, ""))) continue;
    if (process.env.PI_DECISIONS_STRICT_ROWS === "1")
      throw new Error(`a panel row holds a control character: ${JSON.stringify(row)}`);
    rows[i] = row
      .split(COLOR_SPLIT)
      .map((part) => (COLOR_ONLY.test(part) ? part : plain(part).text))
      .join("");
    // A mark is one cell where the control character it replaces may have been none, so the row is fitted again.
    rows[i] = fit(rows[i], width);
  }
  return rows;
}

/**
 * Splits text into lines no wider than width in terminal cells, at spaces where it can. A width below 1 counts as 1.
 * A single character wider than the width, such as a wide character at width 1, takes a line of its own.
 * @param {unknown} text  field text, raw or already Plain
 * @param {number} width
 */
export function wrap(text, width) {
  width = Math.max(1, Math.floor(width) || 1);
  const out = [];
  for (const paragraph of plain(text).lines) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let rest = word;
      while (visibleWidth(rest) > width) {
        if (line) {
          out.push(line);
          line = "";
        }
        const head = takeCells(rest, width);
        out.push(head);
        rest = rest.slice(head.length);
      }
      if (!line) line = rest;
      else if (visibleWidth(line) + 1 + visibleWidth(rest) <= width) line += ` ${rest}`;
      else {
        out.push(line);
        line = rest;
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * A preview's rows, with their spaces as they are, so that a drawn box, a diff or a table keeps its shape. A tab becomes
 * four spaces. A row wider than width continues on the next one, after a space where it has one.
 * @param {unknown} text
 * @param {number} width
 */
function previewLines(text, width) {
  const room = Math.max(1, Math.floor(width) || 1);
  const out = [];
  for (const line of plain(String(text ?? "").replace(/\t/g, "    ")).lines) {
    let rest = line;
    while (visibleWidth(rest) > room) {
      const head = takeCells(rest, room);
      // The whole word moves down, unless the row holds nothing but that word and its indent.
      const space = rest[head.length] === " " ? head.length : head.lastIndexOf(" ");
      const end = space > 0 && head.slice(0, space).trim() ? space : head.length;
      out.push(rest.slice(0, end));
      rest = rest.slice(end === space ? end + 1 : end);
    }
    out.push(rest);
  }
  return out;
}

/**
 * The longest start of text that fits in width terminal cells; at least one character, so wrapping always advances.
 * @param {string} text
 * @param {number} width
 */
function takeCells(text, width) {
  let taken = "";
  for (const ch of text) {
    if (taken && visibleWidth(taken + ch) > width) break;
    taken += ch;
  }
  return taken;
}

/**
 * Cuts plain text to a width in terminal cells, ending with "…" when it was longer.
 * @param {unknown} text  field text, raw or already Plain
 * @param {number} width
 */
export function cut(text, width) {
  const line = plain(text).text;
  if (visibleWidth(line) <= width) return line;
  if (width <= 0) return "";
  let kept = "";
  for (const ch of line) {
    if (visibleWidth(`${kept}${ch}…`) > width) break;
    kept += ch;
  }
  return `${kept}…`;
}

/**
 * How far rows under a choice are indented: five cells, or none when the panel is too narrow to spare them.
 * @param {number} inner
 */
const indentFor = (inner) => (inner >= 12 ? 5 : 0);

/**
 * The row cut to width terminal cells, color codes kept. The last guarantee that no row is wider than the panel, for
 * widths too small for the layout itself.
 * @param {string} row
 * @param {number} width
 */
const fit = (row, width) => (visibleWidth(row) > width ? truncateToWidth(row, Math.max(1, width), "") : row);

/**
 * Prefer a decision-specific color, then the theme's shared header color. Without either,
 * labelColor falls back to the package's own readable color for this background.
 * @param {Theme} theme
 */
export function packageColor(theme) {
  const color = activityColor(theme, PACKAGE) ?? activityColor(theme, "header");
  return labelColor(theme, OWN_COLOR, color, LIGHT_COLOR);
}

/**
 * The label in the package's color, bold.
 * @param {Theme} theme
 * @param {string} text
 */
export function label(theme, text) {
  return paint(theme, text, true);
}

/** The margin on each side: outputPad, at most floor((width - 10) / 2). */
const margin = (/** @type {number} */ width, /** @type {number} */ outputPad) =>
  Math.min(Math.max(0, outputPad), Math.max(0, Math.floor((width - 10) / 2)));

/**
 * How wide the inside of a card is, for the given width and margin.
 * @param {number} width
 */
export function innerWidth(width, outputPad = 0) {
  return width < 12 ? width : Math.max(1, width - 2 * margin(width, outputPad) - 4);
}

/**
 * The outline of a card left in the conversation, the one every card has: the theme's borderMuted, or its muted text
 * where a light theme's border is too faint to see (frameToken from the shared card colors).
 * @param {Theme} theme
 */
export const historyOutline = (theme) => frameToken(/** @type {any} */ (theme));

/**
 * A framed action card: the margin, the label in the top border, then the body inside a thin border. Below 12
 * columns the same rows are drawn without the frame. The border is drawn in `outline`: the open panel, pinned above
 * the prompt like the other boxes that wait there, keeps "muted"; a card left in the conversation takes the outline
 * every card has (`historyOutline`).
 * @param {Theme} theme
 * @param {string} name   the label, such as "DECISION:"
 * @param {string[]} body  rows already colored, each no wider than innerWidth(width, outputPad)
 * @param {number} width
 * @param {number} [outputPad]
 * @param {string} [outline]  the theme token the border is drawn in
 */
export function frame(theme, name, body, width, outputPad = 0, outline = "muted") {
  if (width < 12) return body;
  const pad = " ".repeat(margin(width, outputPad));
  const outer = width - 2 * pad.length;
  const inner = outer - 4;
  const edge = (/** @type {string} */ text) => theme.fg(outline, text);
  const room = outer - 2 - visibleWidth(name) - 2;
  const top =
    room >= 2
      ? `${edge("╭─")}${label(theme, name)}${edge(` ${"─".repeat(room)}╮`)}`
      : edge(`╭${"─".repeat(outer - 2)}╮`);
  const lines = [`${pad}${top}${pad}`];
  for (const row of body) {
    const fill = Math.max(0, inner - visibleWidth(row));
    lines.push(`${pad}${edge("│")} ${row}${" ".repeat(fill)} ${edge("│")}${pad}`);
  }
  lines.push(`${pad}${edge(`╰${"─".repeat(outer - 2)}╯`)}${pad}`);
  return lines;
}

/**
 * A title row: the sign, a space, the bold title cut to fit, and the open or closed marker.
 * @param {Theme} theme
 * @param {string} sign
 * @param {string} title
 * @param {number} inner
 * @param {boolean} open
 */
function titleRow(theme, sign, title, inner, open) {
  const marker = theme.fg("muted", open ? " ▾" : " ▸");
  const room = Math.max(1, inner - 4);
  return `${sign} ${theme.bold(theme.fg("text", cut(title, room)))}${marker}`;
}

/**
 * The open panel's title: the question whole, wrapped onto as many rows as it needs, its own line breaks kept, the
 * first row after the sign and the open marker after the last.
 * @param {Theme} theme
 * @param {string} sign
 * @param {unknown} title
 * @param {number} inner
 */
function titleRows(theme, sign, title, inner) {
  const lines = wrap(title, Math.max(1, inner - 4));
  return lines.map(
    (line, k) =>
      `${k === 0 ? sign : " "} ${theme.bold(theme.fg("text", line))}${k === lines.length - 1 ? theme.fg("muted", " ▾") : ""}`,
  );
}

/**
 * The rows on a question's page: each option, then a typed answer, "Explain", then "chat about this".
 * @param {import("./question.mjs").Question} question
 */
export function rows(question) {
  return [...question.options.map((/** @type {any} */ o) => o.label), TYPE_ROW, EXPLAIN_ROW, CHAT_ROW];
}

/**
 * The panel's starting state: the first question's page, with each question's recommended option selected.
 * @param {import("./question.mjs").Form} form
 * @returns {FormState}
 */
export function startState(form) {
  return {
    page: 0,
    scroll: 0,
    follow: false,
    items: form.questions.map((q) => ({
      index: Math.max(
        0,
        q.options.findIndex((o) => o.label === q.recommended[0]),
      ),
      picked: [],
      typed: "",
      note: "",
      mode: "pick",
      done: false,
    })),
  };
}

/**
 * A panel's state kept in the session, checked against its form: the page, and each question's row, options picked,
 * typed answer, note, open field and whether it is done. Undefined when anything in it does not fit the form, so a
 * panel never comes back on a row or an option its form does not have.
 * @param {import("./question.mjs").Form} form
 * @param {unknown} kept
 * @returns {FormState | undefined}
 */
export function keptState(form, kept) {
  const k = /** @type {any} */ (kept);
  const n = form.questions.length;
  const lastPage = n > 1 ? n : 0;
  if (!k || !Number.isInteger(k.page) || k.page < 0 || k.page > lastPage) return undefined;
  if (k.scroll !== undefined && (!Number.isInteger(k.scroll) || k.scroll < 0)) return undefined;
  if (k.follow !== undefined && typeof k.follow !== "boolean") return undefined;
  if (!Array.isArray(k.items) || k.items.length !== n) return undefined;
  const items = [];
  for (const [i, it] of k.items.entries()) {
    const q = form.questions[i];
    const labels = q.options.map((/** @type {any} */ o) => o.label);
    const fits =
      it &&
      Number.isInteger(it.index) &&
      it.index >= 0 &&
      it.index < rows(q).length &&
      Array.isArray(it.picked) &&
      it.picked.every((/** @type {unknown} */ p) => typeof p === "string" && labels.includes(p)) &&
      typeof it.typed === "string" &&
      typeof it.note === "string" &&
      ["pick", "type", "note"].includes(it.mode) &&
      typeof it.done === "boolean";
    if (!fits) return undefined;
    items.push({
      index: it.index,
      picked: [...it.picked],
      typed: it.typed,
      note: it.note,
      mode: it.mode,
      done: it.done,
    });
  }
  return { page: k.page, scroll: k.scroll ?? 0, follow: k.follow ?? false, items };
}

const isReview = (/** @type {any} */ form, /** @type {any} */ state) =>
  form.questions.length > 1 && state.page === form.questions.length;

/**
 * Each question's answer as the person left it.
 * @param {import("./question.mjs").Form} form
 * @param {FormState} state
 * @returns {Answer[]}
 */
export function answersOf(form, state) {
  return form.questions.map((q, i) => {
    const it = state.items[i];
    const typed = it.typed.trim();
    if (q.multiSelect) {
      const picked = q.options.map((o) => o.label).filter((l) => it.picked.includes(l));
      const answer = typed ? [...picked, typed] : picked;
      return {
        questionId: q.id,
        kind: /** @type {Answer["kind"]} */ (answer.length ? (typed ? "typed" : "option") : "none"),
        answer: answer.length ? answer : null,
        note: it.note.trim(),
      };
    }
    // Typed words are the answer as soon as they are there: the review page shows them, and moving on keeps them.
    // Picking an option clears them, so words still there were typed after any pick; erased, the pick stands again.
    if (typed) return { questionId: q.id, kind: "typed", answer: typed, note: it.note.trim() };
    if (it.picked[0]) return { questionId: q.id, kind: "option", answer: it.picked[0], note: it.note.trim() };
    return { questionId: q.id, kind: "none", answer: null, note: it.note.trim() };
  });
}

/**
 * Applies one key to the panel. Keys are names ("up", "down", "left", "right", "enter", "escape", "tab", "backspace",
 * "space", "pageUp", "pageDown") or text typed. Escape, in every state, ends the panel as "aside": the extension sets
 * the form aside with the state as it is, typed words, note and open field included, so it comes back as it was left.
 * The "Type your own answer" row takes typing as soon as it is selected: there, every letter is text, and ↑ ↓ leave the
 * row. Elsewhere a letter does nothing here: the extension sends it to Pi's prompt. ↓ from a page's last row, or on the review page, returns `toPrompt`: the extension hands the keys to
 * Pi's prompt and the panel stays drawn.
 * @param {import("./question.mjs").Form} form
 * @param {FormState} state
 * @param {string} key
 * @param {{ customBytes?: number, noteBytes?: number, pageStep?: number, maxScroll?: number }} [limits]
 * @returns {{ state: FormState, result?: FormResult, toPrompt?: true }}
 */
export function press(form, state, key, limits = { customBytes: 4096, noteBytes: 2048 }) {
  const customBytes = limits.customBytes ?? 4096;
  const noteBytes = limits.noteBytes ?? 2048;
  const step = Math.max(1, limits.pageStep ?? 8);
  const s = {
    page: state.page,
    scroll: state.scroll ?? 0,
    follow: state.follow ?? false,
    items: state.items.map((it) => ({ ...it, picked: [...it.picked] })),
  };
  const n = form.questions.length;
  const setPage = (/** @type {number} */ nextPage) => {
    const clamped = Math.min(n, Math.max(0, nextPage));
    if (clamped === s.page) return;
    s.page = clamped;
    s.scroll = 0;
    s.follow = false;
  };
  /** @returns {{ state: FormState, result: FormResult }} */
  const submit = () => ({ state: s, result: { kind: "submitted", answers: answersOf(form, s) } });
  /**
   * @param {"chat" | "aside" | "explain"} kind
   * @returns {{ state: FormState, result: FormResult }}
   */
  const close = (kind) => ({ state: s, result: { kind, answers: [] } });
  const advance = () => {
    if (n === 1) return submit();
    const next = s.items.findIndex((it, i) => i > s.page && !it.done);
    setPage(next >= 0 ? next : n);
    return { state: s };
  };
  // Escape closes the panel from every state, and the state stays as it is: the answer or note being typed, its field
  // open, the page and row.
  if (key === "escape") return close("aside");
  if (key === "pageUp") {
    s.scroll = Math.max(0, s.scroll - step);
    s.follow = false;
    return { state: s };
  }
  if (key === "pageDown") {
    const nextScroll = s.scroll + step;
    s.scroll = limits.maxScroll !== undefined ? Math.min(limits.maxScroll, nextScroll) : nextScroll;
    s.follow = false;
    return { state: s };
  }
  if (isReview(form, s)) {
    if (key === "enter") return submit();
    if (key === "down") return { state: s, toPrompt: true };
    if (key === "left" || key === "up") setPage(n - 1);
    else if (/^[1-9]$/.test(key) && Number(key) <= n) setPage(Number(key) - 1);
    return { state: s };
  }
  const q = form.questions[s.page];
  const it = s.items[s.page];
  const all = rows(q);
  // The typed-answer row is a text field in place: selecting it puts the cursor in it.
  const modeAt = (/** @type {number} */ index) => (index === q.options.length ? "type" : "pick");
  const move = (/** @type {number} */ index) => {
    it.index = Math.min(all.length - 1, Math.max(0, index));
    it.mode = modeAt(it.index);
    s.follow = true;
  };
  if (it.mode === "note") {
    if (key === "tab" || key === "enter") {
      it.mode = modeAt(it.index);
      s.follow = true;
    } else if (key === "backspace") {
      it.note = [...it.note].slice(0, -1).join("");
      s.follow = true;
    } else if (key === "space") {
      if (Buffer.byteLength(`${it.note} `, "utf8") <= noteBytes) it.note += " ";
      s.follow = true;
    } else if (isText(key) && Buffer.byteLength(it.note + key, "utf8") <= noteBytes) {
      it.note += key;
      s.follow = true;
    }
    return { state: s };
  }
  if (it.mode === "type") {
    if (key === "up") move(it.index - 1);
    else if (key === "down") move(it.index + 1);
    else if (key === "left" && n > 1) setPage(s.page - 1);
    else if (key === "right" && n > 1) setPage(s.page + 1);
    else if (key === "tab") {
      it.mode = "note";
      s.follow = true;
    } else if (key === "backspace") {
      it.typed = [...it.typed].slice(0, -1).join("");
      // Erased to nothing with no option picked, the question is open again, so moving on can come back to it.
      if (!it.typed.trim() && !it.picked.length) it.done = false;
      s.follow = true;
    } else if (key === "enter") {
      if (it.typed.trim()) {
        // Enter ends a typed answer and moves on. On a question with several choices, options marked with Space stay.
        if (!q.multiSelect) it.picked = [];
        it.done = true;
        return advance();
      }
    } else if (key === "space") {
      if (Buffer.byteLength(`${it.typed} `, "utf8") <= customBytes) it.typed += " ";
      s.follow = true;
    } else if (isText(key) && Buffer.byteLength(it.typed + key, "utf8") <= customBytes) {
      it.typed += key;
      s.follow = true;
    }
    return { state: s };
  }
  if (key === "up") {
    if (it.index === 0 && s.scroll > 0) {
      s.scroll = 0;
      s.follow = false;
    } else move(it.index - 1);
  } else if (key === "down") {
    // ↓ from the last row hands the keys to Pi's prompt; the panel stays as it is.
    if (it.index === all.length - 1) return { state: s, toPrompt: true };
    move(it.index + 1);
  } else if (key === "left" && n > 1) setPage(s.page - 1);
  else if (key === "right" && n > 1) setPage(s.page + 1);
  else if (key === "tab") {
    it.mode = "note";
    s.follow = true;
  } else if (key === "space" && q.multiSelect && it.index < q.options.length) {
    const option = q.options[it.index].label;
    it.picked = it.picked.includes(option) ? it.picked.filter((p) => p !== option) : [...it.picked, option];
    it.done = it.picked.length > 0 || Boolean(it.typed.trim());
    s.follow = true;
  } else if (key === "enter") {
    // The built-in rows are known by their place after the options, never by their text, so an option that shares
    // their wording is still an option.
    const row = all[it.index];
    if (it.index === q.options.length) {
      it.mode = "type";
      s.follow = true;
    } else if (it.index === q.options.length + 1) return close("explain");
    else if (it.index === q.options.length + 2) return close("chat");
    else if (q.multiSelect) {
      // Enter on an option picks it only when nothing is marked or typed yet; otherwise it moves on with the answer as
      // the person left it, so a typed answer is never joined by an option they did not mark.
      if (it.picked.length === 0 && !it.typed.trim()) it.picked = [row];
      it.done = it.picked.length > 0 || Boolean(it.typed.trim());
      if (it.done) return advance();
    } else {
      it.picked = [row];
      it.typed = "";
      it.done = true;
      return advance();
    }
  } else if (/^[1-9]$/.test(key) && Number(key) <= all.length) move(Number(key) - 1);
  return { state: s };
}

/**
 * Whether the panel's current page takes typed text: an answer or a note being typed. Otherwise it is choosing, and
 * text meant for the prompt is left to the prompt.
 * @param {import("./question.mjs").Form} form
 * @param {FormState} state
 */
export function takesText(form, state) {
  if (isReview(form, state)) return false;
  const it = state.items[state.page];
  return it.mode === "type" || it.mode === "note";
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: typed text has no control characters
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
const isText = (/** @type {string} */ key) =>
  typeof key === "string" && key.length > 0 && !CONTROL.test(key) && !NAMES.has(key);
const NAMES = new Set([
  "up",
  "down",
  "left",
  "right",
  "enter",
  "escape",
  "tab",
  "backspace",
  "space",
  "pageUp",
  "pageDown",
]);

/**
 * A muted label and the text being typed after it, wrapped under the label. When less than four cells would be left
 * beside the label, the label takes its own row and the text the full width below it.
 * @param {Theme} theme
 * @param {string} name
 * @param {string} text
 * @param {number} inner
 */
function labelled(theme, name, text, inner) {
  const room = inner - rowWidth(name);
  if (room < 4)
    return [theme.fg("muted", cut(name.trim(), inner)), ...wrap(text, inner).map((l) => theme.fg("text", l))];
  const pad = " ".repeat(rowWidth(name));
  return wrap(text, room).map((line, k) => `${theme.fg("muted", k === 0 ? name : pad)}${theme.fg("text", line)}`);
}

/**
 * Text in the package's color.
 * @param {Theme} theme
 * @param {string} text
 */
function paint(theme, text, bold = false) {
  return theme.style(text, { fg: packageColor(theme), bold });
}

/**
 * The row of tabs at the top of a form with more than one question; the current one in the package's color.
 * @param {Theme} theme
 * @param {import("./question.mjs").Form} form
 * @param {FormState} state
 * @param {number} inner
 */
function tabs(theme, form, state, inner) {
  // Answered means what the review page shows and what is submitted, from answersOf, never from typing state.
  const answered = answersOf(form, state).map((a) => a.answer !== null);
  const parts = form.questions.map((/** @type {any} */ q, /** @type {number} */ i) => {
    const chip = `${answered[i] ? "✓ " : ""}${plain(q.header || msg("card", "tab", { n: i + 1 })).text}`;
    return i === state.page ? paint(theme, chip, true) : theme.fg("muted", chip);
  });
  const review =
    state.page === form.questions.length
      ? paint(theme, msg("card", "review"), true)
      : theme.fg("muted", msg("card", "review"));
  const line = [...parts, review].join(theme.fg("muted", "  ·  "));
  return rowWidth(line) <= inner
    ? line
    : theme.fg(
        "muted",
        cut(
          state.page === form.questions.length
            ? msg("card", "reviewProgress", {
                answered: answered.filter(Boolean).length,
                total: form.questions.length,
              })
            : msg("card", "decisionProgress", { n: state.page + 1, total: form.questions.length }),
          inner,
        ),
      );
}

/**
 * One row of the panel: the marker and the row's label, in the activity color when selected (else the theme's
 * text), then "(recommended)" and the description, muted, on the same row. A description that does not fit wraps onto
 * indented muted rows, so nothing is cut.
 * @param {Theme} theme
 * @param {{ selected: boolean, quiet?: boolean, label: string, recommended: boolean, description: string }} row
 * @param {number} inner
 */
function choiceRows(theme, { selected, quiet = false, label, recommended, description }, inner) {
  // While the prompt has the keys the selected row keeps its place but not its color: a muted "›" and plain text.
  const marker = selected ? (quiet ? theme.fg("muted", "› ") : paint(theme, "→ ")) : "  ";
  const tag = recommended ? msg("card", "recommended") : "";
  const head = wrap(`${label}${tag}`, inner - 2);
  const out = head.map((line, n) => {
    const isLast = n === head.length - 1;
    const plain = isLast && tag && line.endsWith(tag) ? line.slice(0, -tag.length) : line;
    const styled = selected && !quiet ? paint(theme, plain, true) : theme.fg("text", plain);
    return `${n === 0 ? marker : "  "}${styled}${plain !== line ? theme.fg("muted", tag) : ""}`;
  });
  if (!description) return out;
  const room = inner - 2 - rowWidth(head[head.length - 1]);
  const said = plain(description);
  if (!said.multiLine && said.width + 3 <= room) out[out.length - 1] += theme.fg("muted", ` · ${said.text}`);
  else {
    const ind = " ".repeat(indentFor(inner));
    for (const line of wrap(said, inner - ind.length)) out.push(`${ind}${theme.fg("muted", line)}`);
  }
  return out;
}

/**
 * The open decision panel. The question whole in the title, the context whole in muted text, one row per choice (each
 * option, then a typed answer, "Explain", then "Chat about this instead"), the selected option's preview whole under
 * it, the typed answer and the note when there is one, and one muted row of keys. When `maxRows` is smaller than the
 * full card, the content scrolls inside a window with the key row pinned at the bottom. A form of several questions
 * adds a row of tabs under the title, and ends on a review page that shows each question and its answer whole.
 * @param {Theme} theme
 * @param {import("./question.mjs").Form} form
 * @param {FormState} state
 * @param {number} width
 * @param {{ waiting?: number, outputPad?: number, keys?: boolean, maxRows?: number }} [extra]  `keys` false: Pi's
 *   prompt has the keys, so the selection is drawn quiet, the answer shows no cursor and the key row says how to come
 *   back. `maxRows`: the tallest card that fits on screen; when omitted, every row is drawn.
 */
export function questionCard(
  theme,
  form,
  state,
  width,
  { waiting = 0, outputPad = 0, keys: hasKeys = true, maxRows } = {},
) {
  const inner = innerWidth(width, outputPad);
  const n = form.questions.length;
  const muted = (/** @type {string} */ text) => theme.fg("muted", text);
  const titleRowOf = (/** @type {string} */ text) =>
    titleRow(theme, theme.bold(theme.fg("text", "●")), text, inner, true);
  const more = waiting > 0 ? msg("card", "moreWaiting", { count: waiting }) : "";
  const content = [];
  const footer = [];
  /** @type {Record<number, number>} content line → the choice row it belongs to */
  const rowLines = {};
  let activeStart = 0;
  let activeEnd = 0;
  let cursorPriority = false;
  if (isReview(form, state)) {
    content.push(titleRowOf(msg("card", "reviewTitle")));
    content.push(tabs(theme, form, state, inner));
    for (const [i, a] of answersOf(form, state).entries()) {
      const q = form.questions[i];
      const asked = plain(q.text);
      const prefix = `${i + 1}. `;
      const full = `${prefix}${asked.text}`;
      const said = a.answer === null ? null : Array.isArray(a.answer) ? a.answer.join(", ") : a.answer;
      const shown = plain(said ?? msg("card", "noAnswerYet"));
      const color = (/** @type {string} */ text) => (said === null ? theme.fg("warning", text) : paint(theme, text));
      const column = Math.floor(inner / 3) + 2;
      const aligned = Math.max(2, column - rowWidth(full));
      const pad = " ".repeat(rowWidth(full) + aligned + shown.width <= inner ? aligned : 2);
      // Both the question and the answer are drawn whole: side by side when both fit on one row, and wrapped below
      // otherwise, so nothing is cut before submitting.
      if (!asked.multiLine && !shown.multiLine && rowWidth(full) + pad.length + shown.width <= inner) {
        content.push(`${theme.fg("text", full)}${pad}${color(shown.text)}`);
      } else {
        const ind = inner >= 12 ? "   " : "";
        const qLines =
          inner >= 12
            ? wrap(asked, inner - ind.length).map((line, k) => `${k === 0 ? prefix : ind}${line}`)
            : wrap(`${prefix}${asked.text}`, inner);
        for (const line of qLines) content.push(theme.fg("text", line));
        for (const line of wrap(shown, inner - ind.length)) content.push(`${ind}${color(line)}`);
      }
      const noteInd = inner >= 12 ? "   " : "";
      if (a.note)
        for (const line of wrap(msg("card", "note", { note: a.note }), inner - noteInd.length))
          content.push(`${noteInd}${muted(line)}`);
    }
    const hints = hasKeys ? keyHints("review", { questions: n }) : keyHints("prompt");
    for (const line of wrap(`${hints}${more}`, inner)) footer.push(muted(line));
  } else {
    const q = form.questions[state.page];
    const it = state.items[state.page];
    content.push(...titleRows(theme, theme.bold(theme.fg("text", "●")), q.text, inner));
    if (n > 1) content.push(tabs(theme, form, state, inner));
    if (form.context) for (const line of wrap(form.context, inner)) content.push(muted(line));
    if (q.multiSelect) for (const line of wrap(msg("card", "chooseAll"), inner)) content.push(muted(line));
    rows(q).forEach((row, i) => {
      const start = content.length;
      const selected = i === it.index && (it.mode === "pick" || (it.mode === "type" && i === q.options.length));
      const option = q.options[i];
      const box = q.multiSelect && option ? (it.picked.includes(row) ? "[x] " : "[ ] ") : "";
      const label = `${i + 1}. ${box}${row}`;
      const recommended = option !== undefined && q.recommended.includes(row);
      content.push(
        ...choiceRows(
          theme,
          { selected, quiet: !hasKeys, label, recommended, description: option?.description ?? "" },
          inner,
        ),
      );
      const under = " ".repeat(indentFor(inner));
      for (const change of option?.changes ?? [])
        for (const line of wrap(changeLine(change), inner - under.length))
          content.push(`${under}${theme.fg("text", line)}`);
      for (let r = start; r < content.length; r += 1) rowLines[r] = i;
      if (selected && option?.preview) {
        const ind = " ".repeat(indentFor(inner));
        for (const line of previewLines(option.preview, inner - ind.length)) content.push(`${ind}${muted(line)}`);
      }
      if (i === it.index && it.mode === "pick") {
        activeStart = start;
        activeEnd = content.length - 1;
      }
    });
    if (it.mode === "type" || it.typed) {
      const start = content.length;
      const shown = `${it.typed}${it.mode === "type" && hasKeys ? "▏" : ""}`;
      content.push(...labelled(theme, msg("card", "answerField"), shown, inner));
      if (it.mode === "type") {
        activeStart = start;
        activeEnd = content.length - 1;
        cursorPriority = true;
      }
    }
    if (it.note || it.mode === "note") {
      const start = content.length;
      const shown = `${it.note}${it.mode === "note" && hasKeys ? "▏" : ""}`;
      content.push(...labelled(theme, msg("card", "noteField"), shown, inner));
      if (it.mode === "note") {
        activeStart = start;
        activeEnd = content.length - 1;
        cursorPriority = true;
      }
    }
    const keys = !hasKeys
      ? keyHints("prompt")
      : it.mode === "type"
        ? keyHints("answer", { questions: n })
        : it.mode === "note"
          ? keyHints("typing")
          : keyHints("pick", { several: q.multiSelect, questions: n });
    for (const line of wrap(`${keys}${more}`, inner)) footer.push(muted(line));
  }
  const budget =
    typeof maxRows === "number" && Number.isFinite(maxRows) && maxRows > 0 ? Math.floor(maxRows) : undefined;
  // On a terminal too short for a frame, keep the prose readable one row at a time instead of letting Pi clip it.
  const framed = width >= 12 && (budget === undefined || budget >= 5);
  const borderRows = framed ? 2 : 0;
  const unwindowed = borderRows + content.length + footer.length;
  let visible = content;
  let top = 0;
  let maxScroll = 0;
  let pageStep = Math.max(1, content.length - 1);
  let scrollLine = null;
  if (budget !== undefined && unwindowed > budget) {
    // When wrapped hints alone would fill the panel, use a compact hint. The full key list stays in the README.
    if (footer.length > budget - borderRows - 2) {
      footer.splice(0, footer.length);
      if (budget - borderRows >= 3) footer.push(muted(cut(keyHints(hasKeys ? "compact" : "compactPrompt"), inner)));
    }
    const statusRows =
      borderRows + content.length + footer.length > budget && budget - borderRows - footer.length >= 2 ? 1 : 0;
    const viewRows = Math.max(1, budget - borderRows - footer.length - statusRows);
    maxScroll = Math.max(0, content.length - viewRows);
    pageStep = Math.max(1, viewRows - 1);
    top = Math.min(maxScroll, Math.max(0, state.scroll ?? 0));
    if (state.follow && maxScroll > 0) {
      if (cursorPriority) {
        if (activeStart < top) top = Math.max(0, activeStart);
        if (activeEnd >= top + viewRows) top = Math.min(maxScroll, activeEnd - viewRows + 1);
      } else {
        if (activeEnd >= top + viewRows) top = Math.min(maxScroll, activeEnd - viewRows + 1);
        if (activeStart < top) top = Math.max(0, activeStart);
      }
    }
    visible = content.slice(top, top + viewRows);
    if (maxScroll > 0 && statusRows > 0) {
      const aboveCount = top;
      const belowCount = content.length - (top + visible.length);
      const parts = [keyHints("scroll")];
      if (aboveCount > 0) parts.push(msg("card", "above", { count: aboveCount }));
      if (belowCount > 0) parts.push(msg("card", "below", { count: belowCount }));
      scrollLine = muted(cut(parts.join(" · "), inner));
    }
  }
  const body = scrollLine === null ? [...visible, ...footer] : [...visible, scrollLine, ...footer];
  const fitted = body.map((row) => fit(row, inner));
  const lines = framed ? frame(theme, QUESTION_LABEL, fitted, width, outputPad) : fitted;
  const offset = framed ? 1 : 0;
  /** @type {Record<number, number>} */
  const rowAt = {};
  for (const [line, row] of Object.entries(rowLines)) {
    const idx = Number(line);
    if (idx >= top && idx < top + visible.length) rowAt[idx - top + offset] = row;
  }
  return Object.assign(checkedRows(lines, width), {
    rowAt,
    scroll: top,
    maxScroll,
    pageStep,
    viewRows: visible.length,
  });
}

/**
 * Selects the clicked row, and marks or unmarks a multi-select option on the left press.
 * @param {import("./question.mjs").Form} form
 * @param {FormState} state
 * @param {Record<number, number>} rowAt  from questionCard(...).rowAt
 * @param {number} line
 * @param {boolean} [mark]  whether this event is the press rather than the click Pi sends after it
 * @returns {FormState}
 */
export function clickRow(form, state, rowAt, line, mark = false) {
  const row = rowAt[line];
  if (row === undefined || isReview(form, state)) return state;
  const question = form.questions[state.page];
  const items = state.items.map((it, i) =>
    i === state.page
      ? { ...it, index: row, mode: /** @type {"pick" | "type"} */ (row === question.options.length ? "type" : "pick") }
      : it,
  );
  const selected = { ...state, follow: true, items };
  return mark && question.multiSelect && row < question.options.length
    ? press(form, selected, "space").state
    : selected;
}

/**
 * The one-line reminder of a question set aside, shown above the editor until it is reopened. It names every way back:
 * a click on the line where clicks reach Pi (`clicks`, Pi's fullscreen mode), `/question`, and the reopen key. Drawn
 * above another open panel (`overPanel`), where those all act on the open panel, it names none and says the question
 * comes after that panel.
 * @param {Theme} theme
 * @param {string} question
 * @param {number} width
 * @param {{ waiting?: number, outputPad?: number, reopen?: string, clicks?: boolean, overPanel?: boolean }} [extra]
 */
export function asideLine(
  theme,
  question,
  width,
  { waiting = 0, outputPad = 0, reopen = reopenKeyLabel(), clicks = false, overPanel = false } = {},
) {
  const pad = " ".repeat(margin(width, outputPad));
  const more = waiting > 0 ? msg("card", "moreAside", { count: waiting }) : "";
  const avail = Math.max(1, width - 2 * pad.length);
  // The label and the key to bring it back come first; the question takes what room is left, and parts that do not fit
  // are dropped, so the line never runs past the width.
  const name = cut(QUESTION_LABEL, avail);
  const ways = overPanel
    ? msg("card", "afterPanel")
    : msg("card", "waysToAnswer", { click: clicks ? msg("card", "click") : "", reopen });
  const tail = cut(` · ${ways}${more}`, Math.max(0, avail - rowWidth(name) - 1));
  const room = avail - rowWidth(name) - 1 - rowWidth(tail);
  const said = room >= 2 ? cut(plain(question).text.trim(), room) : "";
  return checkedRows(
    [
      `${pad}${label(theme, name)}${said || tail ? " " : ""}${theme.fg("text", said)}${theme.fg("muted", said ? tail : tail.replace(/^ · /, ""))}`,
    ],
    width,
  );
}

/**
 * The receipt for an agent closing a settled question. No part of the card represents an owner answer.
 * @param {Theme} theme
 * @param {import("./desk.mjs").Settlement} settlement
 * @param {number} width
 * @param {number} [outputPad]
 */
export function settledCard(theme, settlement, width, outputPad = 0) {
  const inner = innerWidth(width, outputPad);
  const body = settlement.questions.flatMap((question) =>
    wrap(question, inner).map((line) => theme.bold(theme.fg("text", line))),
  );
  const closure = closedHow(settlement);
  for (const line of wrap(closure, inner)) body.push(theme.fg("text", line));
  return checkedRows(frame(theme, ANSWER_LABEL, body, width, outputPad, historyOutline(theme)), width);
}

/**
 * The card left in the conversation after a form is answered or closed. Closed: one title row and one row of the
 * person's words and the filing state. Open: the context when there is one, then each question, the words, the note,
 * and where its record was saved.
 * @param {Theme} theme
 * @param {{ kind: string, context?: string, questions: { text: string, kind: string, answer: string | string[] | null,
 *   note: string, filing: { ok: boolean, location?: string, bytes?: number, sha256?: string, error?: string } | null }[] }} item
 * @param {number} width
 * @param {boolean} [expanded]
 * @param {number} [outputPad]
 */
export function answerCard(theme, item, width, expanded = false, outputPad = 0) {
  const inner = innerWidth(width, outputPad);
  const words = (/** @type {any} */ q) =>
    q.answer === null ? msg("card", "noAnswer") : Array.isArray(q.answer) ? q.answer.join(", ") : q.answer;
  const answered = item.questions.filter((q) => q.answer !== null);
  const notAnswered = item.kind !== "submitted" || answered.length === 0;
  const filings = answered.map((q) => q.filing);
  const state = notAnswered
    ? {
        sign: theme.bold(theme.fg("warning", "!")),
        status: item.kind === "chat" ? msg("card", "choseChat") : msg("card", "closedNoAnswer"),
      }
    : filings.some((f) => f && !f.ok)
      ? { sign: theme.bold(theme.fg("error", "×")), status: msg("card", "notFiled") }
      : filings.some((f) => f === null)
        ? { sign: theme.bold(theme.fg("text", "●")), status: msg("card", "filing") }
        : {
            sign: theme.bold(theme.fg("success", "✓")),
            status: answered.length > 1 ? msg("card", "filedCount", { count: answered.length }) : msg("card", "filed"),
          };
  const title =
    item.questions.length === 1
      ? item.questions[0].text
      : msg("card", "decisionsCount", { count: item.questions.length });
  const body = [titleRow(theme, state.sign, title, inner, expanded)];
  if (!expanded) {
    // The status always fits; the person's words take what room is left.
    const status = cut(msg("card", notAnswered ? "details" : "detailsAfter", { status: state.status }), inner);
    const said = notAnswered ? "" : item.questions.map(words).join(" · ");
    const room = inner - rowWidth(status);
    const words1 = room >= 2 ? cut(said, room) : "";
    body.push(
      `${theme.fg("text", words1)}${theme.fg("muted", words1 || notAnswered ? status : status.replace(/^ · /, ""))}`,
    );
    return checkedRows(
      frame(
        theme,
        ANSWER_LABEL,
        body.map((row) => fit(row, inner)),
        width,
        outputPad,
        historyOutline(theme),
      ),
      width,
    );
  }
  body.push(theme.fg("muted", "─".repeat(inner)));
  if (item.context) {
    for (const line of wrap(item.context, inner)) body.push(theme.fg("muted", line));
    body.push("");
  }
  for (const [i, q] of item.questions.entries()) {
    if (i > 0) body.push("");
    for (const line of wrap(item.questions.length > 1 ? `${i + 1}. ${q.text}` : q.text, inner))
      body.push(theme.fg("muted", line));
    for (const [k, line] of wrap(notAnswered ? state.status : words(q), inner - 2).entries())
      body.push(
        `${theme.fg("accent", k === 0 ? "➜ " : "  ")}${theme.fg(q.answer === null ? "warning" : "text", line)}`,
      );
    if (q.note)
      for (const line of wrap(msg("card", "note", { note: q.note }), inner)) body.push(theme.fg("muted", line));
    if (q.answer !== null && !notAnswered) {
      const f = q.filing;
      const where =
        f === null
          ? msg("card", "filingWhere")
          : f.ok
            ? msg("card", "savedTo", {
                location: String(f.location),
                bytes: String(f.bytes),
                sha256: String(f.sha256 ?? "").slice(0, 12),
              })
            : msg("card", "notFiledWhere", { error: String(f.error) });
      for (const line of wrap(where, inner)) body.push(theme.fg(f && !f.ok ? "error" : "muted", line));
    }
  }
  return checkedRows(
    frame(
      theme,
      ANSWER_LABEL,
      body.map((row) => fit(row, inner)),
      width,
      outputPad,
      historyOutline(theme),
    ),
    width,
  );
}

/** A theme that adds no color, for tests and plain output. */
export const PLAIN = {
  fg: (/** @type {any} */ _color, /** @type {string} */ text) => text,
  bold: (/** @type {string} */ text) => text,
  style: (/** @type {string} */ text, /** @type {any} */ _options) => text,
};

/**
 * @typedef {{ fg: (color: any, text: string) => string, bold: (text: string) => string,
 *   style: (text: string, options: any) => string, sourcePath?: string, appearance?: string }} Theme
 * @typedef {{ index: number, picked: string[], typed: string, note: string, mode: "pick" | "type" | "note", done: boolean }} ItemState
 * @typedef {{ page: number, scroll?: number, follow?: boolean, items: ItemState[] }} FormState
 * @typedef {{ questionId: string, kind: "option" | "typed" | "none", answer: string | string[] | null, note: string }} Answer
 * @typedef {{ kind: "submitted" | "closed" | "chat" | "aside" | "explain", answers: Answer[] }} FormResult
 */
