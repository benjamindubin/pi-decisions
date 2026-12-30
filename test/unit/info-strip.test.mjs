// pi-decisions' info notices in Pi's terminal interface: a row with no border for one line, and a card with a border that
// opens and closes for several lines.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Theme } from "@earendil-works/pi-coding-agent";
import { colorToRgb, parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { ANSWER_LABEL, packageColor } from "../../lib/card.mjs";
import { INFO_ENTRY, renderInfoStrip } from "../../lib/info-strip.mjs";
import { contrastRatio } from "../../lib/vendor/card-colors.mjs";
import { tempDir } from "../helpers/fixtures.mjs";
import { instance, session } from "../helpers/pi-session.mjs";

const piPkgUrl = import.meta.resolve("@earendil-works/pi-coding-agent");
const piRoot = join(new URL(".", piPkgUrl).pathname, "..");

const BG_KEYS = new Set([
  "selectedBg",
  "userMessageBg",
  "customMessageBg",
  "toolPendingBg",
  "toolSuccessBg",
  "toolErrorBg",
]);

/**
 * Construct a real Pi Theme from a theme JSON file via Pi's public Theme class.
 * @param {string} file
 * @param {string | undefined} sourcePath
 */
function loadThemeJson(file, sourcePath) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  /** @type {Record<string, any>} */
  const vars = data.vars ?? {};
  /** @param {any} v @returns {any} */
  const resolveVal = (v) => (typeof v === "string" && v in vars ? resolveVal(vars[v]) : v);
  /** @type {Record<string, any>} */
  const fg = {};
  /** @type {Record<string, any>} */
  const bg = {};
  for (const [k, v] of Object.entries(data.colors)) {
    const rv = resolveVal(v);
    if (BG_KEYS.has(k)) bg[k] = rv;
    else fg[k] = rv;
  }
  return new Theme(/** @type {any} */ (fg), /** @type {any} */ (bg), "truecolor", {
    name: data.name,
    sourcePath,
  });
}

/** @param {"dark" | "light"} name */
const builtInTheme = (name) => loadThemeJson(join(piRoot, `dist/modes/interactive/theme/${name}.json`), undefined);

function marking() {
  return {
    fg: (/** @type {string} */ token, /** @type {string} */ text) => `<fg:${token}>${text}</fg>`,
    bg: (/** @type {string} */ token, /** @type {string} */ text) => `<bg:${token}>${text}</bg>`,
    bold: (/** @type {string} */ text) => `<b>${text}</b>`,
    style: (/** @type {string} */ text, /** @type {{ bold?: boolean }} */ opts) =>
      `<style:${opts.bold ? "bold" : ""}>${text}</style>`,
  };
}

/** @param {string} row */
const plainText = (row) => row.replace(/<[^>]*>/g, "");

test("single-line info draws a single row with no border on toolPendingBg, at the exact width", () => {
  const msg = "No question is waiting for an answer.";
  const rows = renderInfoStrip(marking(), msg, 60, false, 1);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].startsWith("<bg:toolPendingBg>"));
  assert.ok(rows[0].endsWith("</bg>"));
  assert.equal(visibleWidth(plainText(rows[0])), 60);
  assert.match(plainText(rows[0]), /^ i DECISION: No question is waiting for an answer\.\s+$/);
});

test("single-line info truncates when collapsed and wraps full text when expanded, including narrow widths", () => {
  const long =
    "No question is waiting for an answer. To file a decision that answers no question, type /decide YOUR WORDS.";
  const collapsed = renderInfoStrip(marking(), long, 40, false, 1);
  assert.equal(collapsed.length, 1);
  assert.equal(visibleWidth(plainText(collapsed[0])), 40);
  assert.ok(plainText(collapsed[0]).includes("…"));

  for (const width of [18, 20, 40, 80]) {
    const expanded = renderInfoStrip(marking(), long, width, true, 1);
    assert.ok(expanded.length >= 2, `width ${width}: expanded wraps`);
    for (const row of expanded) assert.equal(visibleWidth(plainText(row)), width, `width ${width}`);
    assert.ok(!plainText(expanded.join("")).includes("…"), `width ${width}: no ellipsis when expanded`);
  }
  assert.deepEqual(renderInfoStrip(marking(), "OK", 1, true, 0).map(plainText), ["…", "O", "K"]);
});

test("multi-line info draws an expandable framed card on toolPendingBg", () => {
  const multi = "item-1  -> decisions/a.md\nitem-2  -> decisions/b.md\n/decisions remove N moves it aside.";
  const collapsed = renderInfoStrip(marking(), multi, 72, false, 1);
  assert.equal(collapsed.length, 3, "top border, one summary row, bottom border");
  assert.match(plainText(collapsed[0]), /╭─ i DECISION: .*2 more · ctrl\+o to expand.*╮/);
  assert.match(plainText(collapsed[1]), /item-1/);

  const expanded = renderInfoStrip(marking(), multi, 72, true, 1);
  assert.equal(expanded.length, 5, "top border, 3 lines, bottom border");
  assert.match(plainText(expanded[0]), /ctrl\+o to collapse/);
  for (const row of [...collapsed, ...expanded]) {
    assert.equal(visibleWidth(plainText(row)), 72);
    assert.ok(row.startsWith("<bg:toolPendingBg>") && row.endsWith("</bg>"));
  }
});

test("dark, light, and custom activity.pi-decisions themes preserve >= 4.5:1 label contrast on toolPendingBg", () => {
  for (const name of /** @type {const} */ (["dark", "light"])) {
    const theme = builtInTheme(name);
    const labelCol = packageColor(theme);
    assert.ok(labelCol, `${name}: strip label color defined`);
    const bgRgb = colorToRgb(theme.colors.toolPendingBg);
    const fgRgb = colorToRgb(labelCol);
    const ratio = contrastRatio([fgRgb.r, fgRgb.g, fgRgb.b], [bgRgb.r, bgRgb.g, bgRgb.b]);
    assert.ok(ratio >= 4.5, `${name}: ratio ${ratio.toFixed(2)}`);
    for (const width of [20, 80, 120]) {
      const rows = renderInfoStrip(theme, "No question is waiting for an answer.", width, false, 1);
      assert.equal(rows.length, 1);
      assert.equal(visibleWidth(rows[0]), width);
      assert.ok(rows[0].startsWith(theme.getBgAnsi("toolPendingBg")));
      assert.ok(rows[0].endsWith("\x1b[49m"));
      assert.ok(
        rows[0].includes(theme.style(ANSWER_LABEL, { fg: labelCol, bold: true })),
        `${name}: label color drawn`,
      );
    }
  }

  const dir = tempDir();
  const base = JSON.parse(readFileSync(join(piRoot, "dist/modes/interactive/theme/dark.json"), "utf8"));
  const customPath = join(dir, "custom.json");
  writeFileSync(
    customPath,
    JSON.stringify({
      ...base,
      name: "custom",
      vars: { ...base.vars, brand: "#FFB347", "activity.pi-decisions": "brand" },
    }),
  );
  const custom = loadThemeJson(customPath, customPath);
  const customCol = packageColor(custom);
  assert.ok(customCol);
  assert.deepEqual(colorToRgb(customCol), colorToRgb(parseColor("#FFB347")));
  // The label is drawn in that color, on one line and on a card.
  const drawn = custom.style(ANSWER_LABEL, { fg: parseColor("#FFB347"), bold: true });
  for (const text of ["one line", "first line\nsecond line"])
    assert.ok(renderInfoStrip(custom, text, 60, false, 1)[0].includes(drawn), text);
});

test("control bytes are sanitized through plain() and checkedRows()", () => {
  const rows = renderInfoStrip(marking(), "bad \u001b[31mred\u0007 text", 60, false, 1);
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].includes("\u001b") && !rows[0].includes("\u0007"));
  assert.match(plainText(rows[0]), /bad \uFFFD\[31mred\uFFFD text/);
});

test("in TUI mode, info commands append INFO_ENTRY (with click-to-expand renderer) instead of ui.notify", async () => {
  const s = session();
  const f = instance(s, { mode: "tui" });
  await f.commands.get("decisions").handler("", f.ctx);
  assert.equal(f.uiNotices.filter((n) => n.type === "info").length, 0, "no Pi gray info notice in TUI");
  const infoEntry = s.entries.find((e) => e.customType === INFO_ENTRY);
  assert.ok(infoEntry, "INFO_ENTRY appended");
  assert.equal(infoEntry.data.text, "No questions or decisions in this session yet.");

  const render = f.renderers.get(INFO_ENTRY);
  assert.ok(render, "INFO_ENTRY renderer registered");
  const longEntry = { id: "e-long", customType: INFO_ENTRY, data: { text: "word ".repeat(30).trim() } };
  const comp = render(longEntry, { expanded: false }, marking());
  assert.equal(comp.render(40).length, 1);
  assert.deepEqual(comp.handleMouse({ type: "click", button: "left" }), { handled: true });
  assert.ok(comp.render(40).length > 1, "left click expands truncated strip");
  assert.deepEqual(comp.handleMouse({ type: "click", button: "left" }), { handled: true });
  assert.equal(comp.render(40).length, 1, "second click collapses strip");
});

test("in non-TUI modes, info commands stay on ui.notify and append no INFO_ENTRY", async () => {
  const s = session();
  const f = instance(s, { mode: "rpc" });
  await f.commands.get("decisions").handler("", f.ctx);
  assert.equal(s.entries.filter((e) => e.customType === INFO_ENTRY).length, 0);
  assert.equal(f.uiNotices.length, 1);
  assert.equal(f.uiNotices[0].type, "info");
});
