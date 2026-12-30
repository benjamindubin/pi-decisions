// The DECISION label, and everything else drawn in the package's color, takes that color one way on every theme: the
// theme's activity.pi-decisions, then activity.header, then white on dark or black on light.
// Drawn with Pi's own dark and light themes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { questionCard, startState } from "../../lib/card.mjs";
import { contrastRatio, LABEL_CONTRAST, themeBackground } from "../../lib/vendor/card-colors.mjs";
import { form, REGION, STORAGE, tempDir } from "../helpers/fixtures.mjs";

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
const dir = tempDir("decisions-theme-");

/** Pi's own theme by name, or a theme file written from it with vars added, as a person's own theme would be. */
function piTheme(/** @type {string} */ name, /** @type {Record<string, string>} */ vars = {}) {
  if (!Object.keys(vars).length) return loadThemeFromPath(join(THEMES, `${name}.json`), "truecolor");
  const base = JSON.parse(readFileSync(join(THEMES, `${name}.json`), "utf8"));
  const file = join(dir, `${name}-${Object.values(vars).join("-").replace(/#/g, "")}.json`);
  writeFileSync(file, JSON.stringify({ ...base, name: "fixture", vars: { ...base.vars, ...vars } }));
  return loadThemeFromPath(file, "truecolor");
}

/** The 24-bit color drawn just before `text` in `line`, as "#RRGGBB". */
function colorBefore(/** @type {string} */ line, /** @type {string} */ text) {
  const at = line.indexOf(text);
  assert.ok(at >= 0, `${JSON.stringify(text)} is drawn`);
  const codes = [...line.slice(0, at).matchAll(/38;2;(\d+);(\d+);(\d+)m/g)].at(-1);
  assert.ok(codes, `${JSON.stringify(text)} has a 24-bit color`);
  return `#${codes
    .slice(1, 4)
    .map((v) => Number(v).toString(16).padStart(2, "0"))
    .join("")}`.toUpperCase();
}

const rgb = (/** @type {string} */ hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const single = form();

/** The colors of the label and of the selected option's marker and label, on the open panel. */
function drawn(/** @type {any} */ theme) {
  const lines = questionCard(theme, single, startState(single), 80);
  const row = lines.find((l) => l.includes("1. Memory")) ?? "";
  return {
    label: colorBefore(lines[0], "DECISION:"),
    marker: colorBefore(row, "→ "),
    option: colorBefore(row, "1. Memory"),
  };
}

test("on a theme that names activity.pi-decisions as its label color, the label is that color", () => {
  const themed = piTheme("dark", { label: "#FFB347", "activity.pi-decisions": "label" });
  assert.deepEqual(drawn(themed), { label: "#FFB347", marker: "#FFB347", option: "#FFB347" });
});

test("decision cards follow the shared header color unless the theme specifies a decision color", () => {
  for (const [name, accent, override] of [
    ["dark", "#BB88FF", "#77DDFF"],
    ["light", "#8A64BC", "#123456"],
  ]) {
    const vars = { label: accent, "activity.header": "label" };
    const shared = piTheme(name, vars);
    assert.deepEqual(drawn(shared), { label: accent, marker: accent, option: accent });
    const custom = piTheme(name, { ...vars, "activity.pi-decisions": override });
    assert.deepEqual(drawn(custom), { label: override, marker: override, option: override });
  }
});

test("on Pi's dark theme, which names no color for the package, the label is the package's own white", () => {
  const dark = piTheme("dark");
  const colors = drawn(dark);
  assert.deepEqual(colors, { label: "#FFFFFF", marker: "#FFFFFF", option: "#FFFFFF" });
  assert.ok(contrastRatio(rgb(colors.label), themeBackground(dark)) >= LABEL_CONTRAST);
  assert.ok(!questionCard(dark, single, startState(single), 80)[0].includes(dark.getFgAnsi("accent")), "not accent");
});

test("on Pi's light theme the label is black, readable on a white page and on an off-white one", () => {
  const light = piTheme("light");
  const colors = drawn(light);
  assert.deepEqual(colors, { label: "#000000", marker: "#000000", option: "#000000" });
  for (const page of ["#EFEEEE", "#FFFFFF"])
    assert.ok(contrastRatio(rgb(colors.option), rgb(page)) >= LABEL_CONTRAST, `readable on ${page}`);
  assert.ok(contrastRatio(rgb(colors.label), themeBackground(light)) >= LABEL_CONTRAST);
  assert.ok(!questionCard(light, single, startState(single), 80)[0].includes(light.getFgAnsi("accent")), "not accent");
});

test("on a theme that names another color for the package, dark or light, the label is that color", () => {
  assert.equal(drawn(piTheme("dark", { "activity.pi-decisions": "#FF00AA" })).label, "#FF00AA");
  assert.equal(drawn(piTheme("light", { "activity.pi-decisions": "#1565C0" })).label, "#1565C0");
  // A value may name another var, as anywhere in a theme.
  assert.equal(drawn(piTheme("light", { teal: "#00695C", "activity.pi-decisions": "teal" })).label, "#00695C");
});

test("the page chips of a form of several questions take the same color", () => {
  const light = piTheme("light");
  const two = form({ questions: [STORAGE, REGION] });
  const lines = questionCard(light, two, startState(two), 100);
  const chips = lines.find((l) => l.includes("Review")) ?? "";
  assert.ok(/38;2;0;0;0m/.test(chips), "the current page's chip is the package's black");
});

test("the package's earlier colors are named nowhere", () => {
  const root = join(import.meta.dirname, "..", "..");
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !f.startsWith("lib/vendor/") && f !== "test/unit/label-color.test.mjs");
  const old = ["chart" + "reuse", "dark " + "orange", "yellow" + "-green", "#c6" + "ff00", "#a6" + "6900"];
  const found = files.filter((f) => {
    const text = readFileSync(join(root, f), "utf8").toLowerCase();
    return old.some((word) => text.includes(word));
  });
  assert.deepEqual(found, []);
});
