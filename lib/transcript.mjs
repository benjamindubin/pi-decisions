// Reads a Claude Code transcript (JSON lines) for prompts and queued messages marked with origin kind "human".
// Tool results, including Claude Code's question-tool answers, and subagent messages are not typed messages.
import { readLines } from "./lines.mjs";
import { msg } from "./messages.mjs";

/**
 * The text of a message's content when it is only text, or null.
 * @param {any} content
 */
export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length === 0) return null;
  const parts = [];
  for (const block of content) {
    if (block?.type !== "text" || typeof block.text !== "string") return null;
    parts.push(block.text);
  }
  return parts.join("\n");
}

/**
 * Whether the entry is a message the person typed: its words, or the reason it is not.
 * @returns {{ ok: true, text: string, at: string | null } | { ok: false, reason: string }}
 * @param {any} entry
 */
export function typedBy(entry) {
  if (!entry || typeof entry !== "object") return { ok: false, reason: msg("transcript", "notObject") };
  if (entry.isSidechain) return { ok: false, reason: msg("transcript", "subagent") };
  const content = entry.message?.content;
  if (
    Object.hasOwn(entry, "toolUseResult") ||
    (Array.isArray(content) && content.some((block) => block?.type === "tool_result"))
  )
    return { ok: false, reason: msg("transcript", "toolResult") };
  if (entry.type === "attachment") {
    const a = entry.attachment;
    if (a?.type === "queued_command" && a.origin?.kind === "human" && typeof a.prompt === "string") {
      if (!a.prompt.trim()) return { ok: false, reason: msg("transcript", "noText") };
      return { ok: true, text: a.prompt, at: stamp(a.timestamp) ?? stamp(entry.timestamp) };
    }
    return { ok: false, reason: msg("transcript", "otherAttachment") };
  }
  if (entry.type !== "user")
    return {
      ok: false,
      reason: msg("transcript", "otherEntry", { type: entry.type ?? msg("transcript", "typeless") }),
    };
  if (entry.origin?.kind !== "human")
    return {
      ok: false,
      reason: msg("transcript", "notHuman", { origin: entry.origin?.kind ?? msg("transcript", "noOrigin") }),
    };
  const text = textOf(content);
  if (text === null || !text.trim()) return { ok: false, reason: msg("transcript", "noText") };
  return { ok: true, text, at: stamp(entry.timestamp) };
}

/**
 * The transcript's entries, with their line numbers. A line that is not JSON is skipped.
 * @param {string} path
 */
export function readTranscript(path) {
  // A torn last line while the session writes, or a line in another format, is skipped (`readLines`).
  return readLines(path).entries;
}

/**
 * The person's message with this uuid, the assistant text just before it (the question that was asked), and the
 * session id, or the reason it cannot be filed.
 * @param {{ line: number, entry: any }[]} entries
 * @param {string} uuid
 * @returns {{ ok: true, text: string, at: string | null, line: number, session: string | null, asked: string | null }
 *   | { ok: false, reason: string }}
 */
export function findTyped(entries, uuid) {
  // Entries without a uuid exist, so an empty one would find the first of those.
  if (!uuid) return { ok: false, reason: msg("transcript", "noUuid") };
  const index = entries.findIndex(({ entry }) => entry?.uuid === uuid);
  if (index < 0) return { ok: false, reason: msg("transcript", "noEntry", { uuid }) };
  return typedAt(entries, index);
}

/**
 * `findTyped` for an entry already found, by its place among the entries.
 * @param {{ line: number, entry: any }[]} entries
 * @param {number} index
 * @returns {ReturnType<typeof findTyped>}
 */
export function typedAt(entries, index) {
  const { entry, line } = entries[index];
  const typed = typedBy(entry);
  if (!typed.ok) return typed;
  let asked = null;
  for (let i = index - 1; i >= 0 && asked === null; i -= 1) {
    const e = entries[i].entry;
    if (e?.isSidechain || e?.type !== "assistant") continue;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    const text = blocks
      .filter((/** @type {any} */ b) => b?.type === "text" && typeof b.text === "string")
      .map((/** @type {any} */ b) => b.text)
      .join("\n")
      .trim();
    if (text) asked = text;
  }
  return { ok: true, text: typed.text, at: typed.at, line, session: entry.sessionId ?? null, asked };
}

/**
 * A transcript timestamp, kept only when it is text; anything else counts as no timestamp.
 * @param {unknown} value
 */
function stamp(value) {
  return typeof value === "string" && value ? value : null;
}
