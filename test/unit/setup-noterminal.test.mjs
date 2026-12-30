// Without a terminal and without saved settings or --answers, setup asks nothing: it uses the documented default,
// records in ./decisions under the working folder, says so, and finishes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/fixtures.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("setup with no terminal uses the default, says which, and does not wait for an answer", () => {
  const home = tempDir();
  const config = join(home, ".config", "pi-decisions", "config.json");
  const r = spawnSync(process.execPath, [join(repo, "script", "setup.mjs")], {
    encoding: "utf8",
    input: "",
    timeout: 20_000,
    env: {
      HOME: home,
      PATH: dirname(process.execPath),
      PI_DECISIONS_CONFIG: config,
    },
  });
  const out = `${r.stdout}${r.stderr}`;
  assert.equal(r.signal, null, `setup finished instead of waiting: ${out}`);
  assert.equal(r.status, 0, out);
  assert.doesNotMatch(out, /Choice \[1\]:/, "no question is asked without a terminal");
  assert.match(out, /No terminal/i);
  assert.match(out, /\.\/decisions/, "it names the default it used");
  assert.match(out, /--reconfigure/, "it says how to choose later");
  assert.equal(existsSync(config), false, "the default needs no settings file");
});
