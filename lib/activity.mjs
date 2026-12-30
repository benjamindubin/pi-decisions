// The active theme's color for an activity, read from vars["activity.<key>"] in the theme's file. This is the
// activity-color contract of the Midnight theme's guide for package authors, copied here so this package depends on
// nothing but Node and Pi's own pi-tui. A built-in theme has no file and gives undefined; packageColor in card.mjs
// then uses the package's own color.
import { readFileSync, statSync } from "node:fs";
import { parseColor } from "@earendil-works/pi-tui";

// Theme file path → its vars and the file's modification time when they were read.
const activityCache = new Map();

/**
 * @param {{ sourcePath?: string } | undefined} theme
 * @param {string} key
 */
export function activityColor(theme, key) {
  const path = theme?.sourcePath;
  if (!path) return undefined;
  let mtime = -1;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {}
  let entry = activityCache.get(path);
  if (!entry || entry.mtime !== mtime) {
    let vars = {};
    try {
      vars = JSON.parse(readFileSync(path, "utf8")).vars ?? {};
    } catch {}
    entry = { mtime, vars };
    activityCache.set(path, entry);
  }
  let value = entry.vars[`activity.${key}`];
  // A value may name another var, as anywhere in a theme.
  for (let i = 0; i < 8 && typeof value === "string" && Object.hasOwn(entry.vars, value); i++)
    value = entry.vars[value];
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  try {
    return parseColor(value) ?? undefined;
  } catch {
    return undefined;
  }
}
