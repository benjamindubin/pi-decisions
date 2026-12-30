// The two outlines, by where a frame is drawn. The open DECISION panel is pinned above the prompt, as the other boxes
// that wait there are, and keeps the theme's muted color. A card left in the conversation, the answered DECISION card
// closed or open and the card of a decision typed with /decide, takes the outline every card has: the theme's
// borderMuted, or its muted text on a light theme whose borderMuted is too faint on white (frameToken from the shared
// card colors). Drawn with Pi's own dark and light themes and a theme with Midnight's outline and muted colors.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answerCard, questionCard, startState } from "../../lib/card.mjs";
import { frameToken } from "../../lib/vendor/card-colors.mjs";
import { form, STORAGE, tempDir } from "../helpers/fixtures.mjs";

const THEMES = join(
  import.meta.dirname,
  "..",
  "..",
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "modes",
  "interactive",
  "theme",
);
const { loadThemeFromPath } = await import(join(THEMES, "theme.js"));
const dir = tempDir("decisions-frame-");

/** Pi's dark theme with Midnight's outline and muted text colors, as the Midnight theme names them. */
function midnightLike() {
  const base = JSON.parse(readFileSync(join(THEMES, "dark.json"), "utf8"));
  const file = join(dir, "midnight-like.json");
  writeFileSync(
    file,
    JSON.stringify({
      ...base,
      name: "midnight-like",
      colors: { ...base.colors, borderMuted: "#2A2F37", muted: "#6B7480" },
    }),
  );
  return loadThemeFromPath(file, "truecolor");
}

const THEME_CASES = {
  "a theme with Midnight's colors": midnightLike(),
  "Pi's dark theme": loadThemeFromPath(join(THEMES, "dark.json"), "truecolor"),
  "Pi's light theme": loadThemeFromPath(join(THEMES, "light.json"), "truecolor"),
};

const BORDER = /[╭╮╰╯│─]/;
const ESC = String.fromCharCode(27);

/** Each visible character of a row with the 24-bit color code in force when it was drawn ("" for none). */
function cells(/** @type {string} */ row) {
  /** @type {{ ch: string, color: string }[]} */
  const out = [];
  let color = "";
  for (let i = 0; i < row.length; i++) {
    if (row[i] === ESC && row[i + 1] === "[") {
      const end = row.indexOf("m", i);
      const code = row.slice(i, end + 1);
      if (code.includes("38;2;")) color = code;
      else if (code === `${ESC}[39m` || code === `${ESC}[0m`) color = "";
      i = end;
      continue;
    }
    out.push({ ch: row[i], color });
  }
  return out;
}

/** The colors of the frame's border characters: every one on the first and last rows, and the side of each row. */
function borderColors(/** @type {string[]} */ lines) {
  const colors = new Set();
  for (const [k, line] of lines.entries()) {
    const row = cells(line).filter((c) => c.ch !== " ");
    const frame = k === 0 || k === lines.length - 1 ? row.filter((c) => BORDER.test(c.ch)) : [row[0], row.at(-1)];
    for (const c of frame) if (c && BORDER.test(c.ch)) colors.add(c.color);
  }
  return [...colors];
}

const filing = { ok: true, location: "/tmp/d.md", bytes: 10, sha256: "a".repeat(64) };
const answered = {
  kind: "submitted",
  questions: [{ text: STORAGE.question, kind: "option", answer: "Disk", note: "", filing }],
};
const typed = {
  kind: "submitted",
  questions: [
    {
      text: "Ship on Fridays only after the review.",
      kind: "volunteered",
      answer: "Ship on Fridays",
      note: "",
      filing,
    },
  ],
};

for (const [name, theme] of Object.entries(THEME_CASES)) {
  test(`${name}: the open panel, pinned above the prompt, keeps the muted outline`, () => {
    const single = form();
    assert.deepEqual(borderColors(questionCard(theme, single, startState(single), 80)), [theme.getFgAnsi("muted")]);
  });

  test(`${name}: the cards left in the conversation take the card outline, ${frameToken(theme)}`, () => {
    if (name !== "Pi's light theme") assert.equal(frameToken(theme), "borderMuted");
    const expected = theme.getFgAnsi(frameToken(theme));
    const cases = {
      "the answered card, closed": answerCard(theme, answered, 80, false),
      "the answered card, open": answerCard(theme, answered, 80, true),
      "the typed decision's card": answerCard(theme, typed, 80, true),
    };
    for (const [what, lines] of Object.entries(cases))
      assert.deepEqual(borderColors(lines), [expected], `${what} on ${name}`);
  });
}
