// The default backend needs no settings file: --check does not count its absence as missing, and --reconfigure
// without a terminal keeps a setting already saved and says so, instead of announcing a default it does not apply.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @param {string} home
 */
function setup(home, /** @type {string[]} */ ...args) {
  const config = join(home, ".config", "pi-decisions", "config.json");
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
    encoding: "utf8",
    input: "",
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: config,
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, config };
}

test("--check does not report a missing settings file when the default applies", () => {
  const home = tempDir();
  setup(home);
  const check = setup(home, "--check");
  assert.doesNotMatch(check.out, /no settings/i, check.out);
  assert.match(check.out, /\.\/decisions in the working folder/);
});

test("--reconfigure without a terminal keeps a saved folder and names it", () => {
  const home = tempDir();
  const config = join(home, ".config", "pi-decisions", "config.json");
  mkdirSync(dirname(config), { recursive: true });
  const folder = join(home, "records");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: folder } }));
  const r = setup(home, "--reconfigure");
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /the default applies/, "it does not announce a default it does not apply");
  assert.match(r.out, new RegExp(folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "it names the place still in use");
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")).backend, { kind: "folder", path: folder });
});

test("setup run again with a saved setting and no terminal says where records go", () => {
  const home = tempDir();
  const config = join(home, ".config", "pi-decisions", "config.json");
  mkdirSync(dirname(config), { recursive: true });
  const folder = join(home, "records");
  writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: folder } }));
  const r = setup(home);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`saved to:? ${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), r.out);
});
