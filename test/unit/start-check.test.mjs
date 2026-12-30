// Node 23, 24.0 and 24.1 have no `import.meta.main`. A program that asks for it there does nothing and says nothing, so
// each program is started here with that property taken away.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));

/** Loaded before the program: takes `import.meta.main` away from the package's command, after its first line. */
const WITHOUT_MAIN = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from "node:module";
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (!url.endsWith("/bin/pi-decisions")) return loaded;
      const source = String(loaded.source);
      const end = source.indexOf("\\n") + 1;
      const taken = "delete import.meta.main; if (import.meta.main !== undefined) throw new Error('still there');\\n";
      return { ...loaded, source: source.slice(0, end) + taken + source.slice(end) };
    },
  });
`)}`;

for (const [name, folder] of [
  ["its own path", () => repo],
  [
    "a linked checkout folder",
    () => {
      const linked = join(tempDir(), "linked checkout");
      symlinkSync(repo, linked, "dir");
      return linked;
    },
  ],
])
  test(`pi-decisions started through ${name} answers on a Node version without import.meta.main`, () => {
    const command = join(/** @type {() => string} */ (folder)(), "bin", "pi-decisions");
    const ran = spawnSync(process.execPath, ["--import", WITHOUT_MAIN, command, "--help"], { encoding: "utf8" });
    assert.match(ran.stderr, /^usage: pi-decisions /);
  });
