// Info strip and multi-line expandable info card for pi-decisions' terminal UI notices:
// - One-line info (one fact, empty-command hint, or single-line confirmation) draws as a frameless row on the
//   theme's toolPendingBg reading "i", DECISION: bold in this package's color, then the notice in the theme's
//   text color. A long collapsed notice ends in "…"; clicking it or pressing Ctrl+O wraps the whole text.
// - Multi-line info (such as /decisions lists or multi-record retries) draws as an expandable card framed in
//   historyOutline(theme) on toolPendingBg, showing the first line when collapsed and every line when expanded.
// Every row passes through plain() and checkedRows() so no raw control sequence reaches the terminal.

import { ANSWER_LABEL, checkedRows, historyOutline, packageColor, plain, visibleWidth, wrap } from "./card.mjs";
import { msg } from "./messages.mjs";

/** Session entry type holding one TUI info strip or card notice ({ text }). */
export const INFO_ENTRY = "pi-decisions-info";

/** @typedef {import("@earendil-works/pi-coding-agent").Theme} Theme */
/** @typedef {{ text: string, style?: (text: string) => string }} Segment */

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Clip styled segments to at most `width` cells with `ellipsis` when truncated, emitting no inner SGR resets.
 * @param {Segment[]} segments
 * @param {number} width
 * @param {string} ellipsis
 * @returns {{ text: string, width: number }}
 */
function clip(segments, width, ellipsis) {
  const styled = (/** @type {Segment} */ s, /** @type {string} */ t) => (s.style && t ? s.style(t) : t);
  const total = segments.reduce((sum, s) => sum + visibleWidth(s.text), 0);
  if (total <= width) return { text: segments.map((s) => styled(s, s.text)).join(""), width: total };
  let out = "";
  let used = 0;
  for (const s of segments) {
    let kept = "";
    for (const { segment } of graphemes.segment(s.text)) {
      const w = visibleWidth(segment);
      if (used + w > width - 1) return { text: out + styled(s, kept) + ellipsis, width: used + 1 };
      kept += segment;
      used += w;
    }
    out += styled(s, kept);
  }
  return { text: out, width: used };
}

/**
 * Render one info notice for Pi's chat. A one-line notice is a single row with no border on the toolPendingBg
 * background; a notice of several lines is a bordered card on that background, which opens and closes. Every row has exact visible width `columns`.
 * @param {any} theme
 * @param {unknown} rawText
 * @param {number} width
 * @param {boolean} [expanded]
 * @param {number} [outputPad]
 * @returns {string[]}
 */
export function renderInfoStrip(theme, rawText, width, expanded = false, outputPad = 0) {
  const columns = Math.floor(width);
  if (columns <= 0) return [];
  const safe = plain(rawText);
  const lines = safe.lines.map((l) => l.trimEnd());
  const nonEmpty = lines.filter((l) => l.length > 0);
  const pad = Math.min(Math.max(0, outputPad), Math.max(0, Math.floor((columns - 12) / 2)));
  const inner = columns - pad * 2;
  const paintText = (/** @type {string} */ s) => (theme?.fg ? theme.fg("text", s) : s);
  const paintMuted = (/** @type {string} */ s) => (theme?.fg ? theme.fg("muted", s) : s);
  const bold = (/** @type {string} */ s) => (theme?.bold ? theme.bold(s) : s);
  const labelCol = packageColor(theme);
  const paintLabel = (/** @type {string} */ s) =>
    labelCol && theme?.style ? theme.style(s, { fg: labelCol, bold: true }) : bold(s);
  const paintFrame = (/** @type {string} */ s) => (theme?.fg ? theme.fg(historyOutline(theme), s) : s);
  const bgRow = (/** @type {string} */ content, /** @type {number} */ used) => {
    const line = " ".repeat(pad) + content + " ".repeat(Math.max(0, inner - used) + pad);
    return theme?.bg ? theme.bg("toolPendingBg", line) : line;
  };
  /** @type {Segment[]} */
  const lead = [
    { text: "i", style: (s) => paintText(bold(s)) },
    { text: " " },
    { text: ANSWER_LABEL, style: paintLabel },
    { text: " " },
  ];
  const leadWidth = lead.reduce((sum, s) => sum + visibleWidth(s.text), 0);

  if (lines.length > 1) {
    return checkedRows(
      renderInfoCard({
        lines,
        nonEmpty,
        columns,
        pad,
        inner,
        expanded,
        lead,
        paintText,
        paintMuted,
        paintFrame,
        bgRow,
      }),
      columns,
    );
  }

  const message = lines[0] ?? "";
  const room = inner - leadWidth;
  if (!expanded) {
    const clipped = clip([...lead, { text: message, style: paintText }], inner, paintText("…"));
    return checkedRows([bgRow(clipped.text, clipped.width)], columns);
  }
  const fitChunk = (/** @type {string} */ chunk, /** @type {number} */ maxW) => {
    const shown = chunk.trimEnd();
    const w = visibleWidth(shown);
    if (w <= maxW) return { text: paintText(shown), width: w };
    return clip([{ text: shown, style: paintText }], maxW, paintText("…"));
  };
  if (room < 8) {
    const leadClip = clip(lead, inner, paintText("…"));
    const body = (message.length ? wrap(message, inner) : [""]).map((part) => {
      const fitted = fitChunk(part, inner);
      return bgRow(fitted.text, fitted.width);
    });
    return checkedRows([bgRow(leadClip.text, leadClip.width), ...body], columns);
  }
  const start = lead.map((s) => (s.style ? s.style(s.text) : s.text)).join("");
  const parts = message.length ? wrap(message, room) : [""];
  const rows = parts.map((part, i) => {
    const fitted = fitChunk(part, room);
    return bgRow((i === 0 ? start : " ".repeat(leadWidth)) + fitted.text, leadWidth + fitted.width);
  });
  return checkedRows(rows, columns);
}

/**
 * Multi-line expandable framed card on toolPendingBg. Falls back cleanly at narrow widths (< 12 inner cols).
 * @param {{
 *   lines: string[],
 *   nonEmpty: string[],
 *   columns: number,
 *   pad: number,
 *   inner: number,
 *   expanded: boolean,
 *   lead: Segment[],
 *   paintText: (s: string) => string,
 *   paintMuted: (s: string) => string,
 *   paintFrame: (s: string) => string,
 *   bgRow: (content: string, used: number) => string,
 * }} ctx
 * @returns {string[]}
 */
function renderInfoCard(ctx) {
  const { lines, nonEmpty, inner, expanded, lead, paintText, paintMuted, paintFrame, bgRow } = ctx;
  const summary = nonEmpty[0] ?? "";
  const extraCount = Math.max(0, nonEmpty.length - 1);
  if (inner < 12) {
    const leadClip = clip(lead, inner, paintText("…"));
    if (!expanded) {
      const clipped = clip([...lead, { text: summary, style: paintText }], inner, paintText("…"));
      return [bgRow(clipped.text, clipped.width)];
    }
    const body = lines.flatMap((line) =>
      (line.length ? wrap(line, inner) : [""]).map((part) => {
        const shown = part.trimEnd();
        const w = visibleWidth(shown);
        if (w <= inner) return bgRow(paintText(shown), w);
        const cut = clip([{ text: shown, style: paintText }], inner, paintText("…"));
        return bgRow(cut.text, cut.width);
      }),
    );
    return [bgRow(leadClip.text, leadClip.width), ...body];
  }

  const topWidth = inner - 2;
  const bodyWidth = inner - 4;
  /** @type {Segment[]} */
  const titleSegs = [{ text: " " }, ...lead];
  const titleWidth = titleSegs.reduce((s, seg) => s + visibleWidth(seg.text), 0);
  const hint = expanded ? msg("card", "collapse") : msg("card", "expand", { count: extraCount });
  const hintWidth = visibleWidth(hint);
  let topContent;
  if (1 + titleWidth + 1 + hintWidth <= topWidth) {
    const dashes = "─".repeat(topWidth - 1 - titleWidth - hintWidth);
    const titleStr = titleSegs.map((s) => (s.style ? s.style(s.text) : s.text)).join("");
    topContent = paintFrame("╭─") + titleStr + paintFrame(dashes) + paintMuted(hint) + paintFrame("╮");
  } else {
    const titleClip = clip(titleSegs, Math.max(1, topWidth - 1), paintText("…"));
    const dashes = "─".repeat(Math.max(0, topWidth - 1 - titleClip.width));
    topContent = paintFrame("╭─") + titleClip.text + paintFrame(`${dashes}╮`);
  }
  const bottomContent = paintFrame(`╰${"─".repeat(topWidth)}╯`);
  const bar = paintFrame("│");
  const bodyRows = (expanded ? lines.flatMap((line) => (line.length ? wrap(line, bodyWidth) : [""])) : [summary]).map(
    (part) => {
      const fitted = clip([{ text: part.trimEnd(), style: paintText }], bodyWidth, paintText("…"));
      const fill = " ".repeat(Math.max(0, bodyWidth - fitted.width));
      return bgRow(`${bar} ${fitted.text}${fill} ${bar}`, inner);
    },
  );
  return [bgRow(topContent, inner), ...bodyRows, bgRow(bottomContent, inner)];
}
