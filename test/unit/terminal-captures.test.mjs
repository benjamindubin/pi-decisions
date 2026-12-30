// The terminal test files run side by side, and with PI_DECISIONS_CAPTURE_DIR set each run of real Pi keeps its screens
// under the capture name it gives runPi. Every run names its capture, and no two runs in any two files share a name, so
// no two files write the same capture file at once.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakePiSettings } from "../helpers/fake-model.mjs";

const root = join(import.meta.dirname, "..", "..");

test("each terminal fixture starts on the fake model with first-run onboarding already dismissed", () => {
  const first = fakePiSettings();
  Object.assign(first, { theme: "light", packages: ["other"] });
  assert.deepEqual(fakePiSettings(), {
    defaultProvider: "fake-provider",
    defaultModel: "fake-model",
    radiusIntroShown: true,
  });
});

/** The files that run real Pi through runPi, relative to the repository. */
function runners() {
  const integration = readdirSync(join(root, "test", "integration"))
    .filter((n) => n.endsWith(".test.mjs"))
    .map((n) => join("test", "integration", n));
  return [join("test", "helpers", "terminal.mjs"), ...integration];
}

/**
 * Each call of runPi in a file, by the text of its options: from "runPi({" to the "})" that closes it.
 * @param {string} text
 */
function calls(text) {
  /** @type {string[]} */
  const found = [];
  // The definition of runPi takes its options apart rather than calling it, so it is not a run.
  for (const start of text.matchAll(/(?<!function )\brunPi\(\{/g)) {
    let depth = 0;
    let end = /** @type {number} */ (start.index) + "runPi(".length;
    for (; end < text.length; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth === 0) break;
    }
    found.push(text.slice(/** @type {number} */ (start.index), end + 1));
  }
  return found;
}

test("every run of real Pi in the terminal tests names its own capture, and no two share one", () => {
  /** @type {Map<string, string>} */
  const where = new Map();
  /** @type {string[]} */
  const unnamed = [];
  /** @type {string[]} */
  const shared = [];
  for (const file of runners()) {
    const text = readFileSync(join(root, file), "utf8");
    for (const call of calls(text)) {
      // The name: the expression after "captureName:" up to the end of its line, with each quoted name in it.
      const expression = /\bcaptureName: ([^\n]*)/.exec(call)?.[1];
      if (expression === undefined) {
        unnamed.push(`${file}: ${call.split("\n")[0]}`);
        continue;
      }
      for (const [name] of expression.matchAll(/"[^"]*"|`[^`]*`/g)) {
        const first = where.get(name);
        if (first) shared.push(`${name} in ${first} and ${file}`);
        else where.set(name, file);
      }
    }
  }
  assert.deepEqual(unnamed, [], "runs that name no capture");
  assert.deepEqual(shared, [], "capture names used twice");
  assert.ok(where.size > 0, "the capture names were found");
});
