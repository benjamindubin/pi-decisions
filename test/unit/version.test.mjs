// `pi-decisions --version`, alone, prints the package's version and succeeds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../lib/cli.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const json = (/** @type {string} */ file) => JSON.parse(readFileSync(join(repo, file), "utf8"));

/** What one run of the command returns and prints. */
async function run(/** @type {string[]} */ ...argv) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await main(
    argv,
    {},
    (/** @type {string} */ text) => out.push(text),
    (/** @type {string} */ text) => err.push(text),
  );
  return { code, out, err };
}

test("--version alone prints the version in package.json and exits 0", async () => {
  assert.deepEqual(await run("--version"), { code: 0, out: [json("package.json").version], err: [] });
  const ran = spawnSync(process.execPath, [join(repo, "bin", "pi-decisions"), "--version"], { encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, `${json("package.json").version}\n`, ""]);
});

test("--version beside anything else prints no version", async () => {
  for (const argv of [
    ["--version", "close"],
    ["close", "--version"],
    ["file-transcript", "--version"],
  ]) {
    const { code, out, err } = await run(...argv);
    assert.deepEqual([code, out], [2, []], argv.join(" "));
    assert.match(err.join("\n"), /usage: pi-decisions /);
  }
});

test("repo.json declares --version", () => {
  const command = json("repo.json").commands.find((/** @type {{ name: string }} */ c) => c.name === "pi-decisions");
  assert.ok(command.subcommands.some((/** @type {{ name: string }} */ s) => s.name === "--version"));
});
