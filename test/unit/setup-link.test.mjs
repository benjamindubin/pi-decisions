// --check counts the command as installed only when the link points to this package's command, and uninstall removes
// the link only while it still does, so a dangling link or someone else's program is reported and left alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @param {string} home
 */
function setup(home, /** @type {string[]} */ ...args) {
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
    encoding: "utf8",
    input: "",
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: join(home, "config.json"),
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("--check reports a dangling link and a link to another program as not linked", () => {
  for (const target of ["/nonexistent/pi-decisions", "/bin/echo"]) {
    const home = tempDir();
    const link = join(home, ".local", "bin", "pi-decisions");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link);
    const check = setup(home, "--check");
    assert.match(check.out, /not linked/, `a link to ${target} is not this package's command: ${check.out}`);
  }
});

test("uninstall leaves a link that no longer points to this package's command", () => {
  const home = tempDir();
  setup(home);
  const link = join(home, ".local", "bin", "pi-decisions");
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  rmSync(link);
  const other = join(home, "other-tool");
  writeFileSync(other, "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(other, link);
  setup(home, "--uninstall");
  assert.equal(existsSync(link) && readlinkSync(link) === other, true, "someone else's link is left in place");
});
