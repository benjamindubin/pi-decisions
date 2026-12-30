// The package check in a checkout with no GitHub origin of its own, and the leftover check beside the pool's folders.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../helpers/fixtures.mjs";
import { REPO, run } from "../helpers/setup-run.mjs";

/**
 * Runs the package check on a small package in a folder with no git, and returns its problems, publint's apart.
 * @param {import("node:test").TestContext} t
 * @param {string} url  package.json's repository.url
 */
async function problems(t, url) {
  const dir = tempDir("pi-decisions-package-", t);
  const pkg = {
    name: "pi-example",
    version: "1.0.0",
    license: "MIT",
    keywords: ["pi-package"],
    files: ["index.js"],
    repository: { type: "git", url },
    pi: { extensions: ["./index.js"] },
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  writeFileSync(join(dir, "repo.json"), JSON.stringify({ name: "pi-example", version: "1.0.0", license: "MIT" }));
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## [1.0.0] - 2026-01-01\n");
  writeFileSync(join(dir, "LICENSE"), "MIT License\n");
  writeFileSync(join(dir, "index.js"), "export {};\n");
  // A git repository around the temporary folder must not lend it an origin.
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: join(dir, "..") };
  const result = await run(t, process.execPath, [join(REPO, "script", "check-package.mjs")], { cwd: dir, env });
  // A check that dies says nothing about the package, which must not read as a pass.
  assert.doesNotMatch(result.out, /Command failed|^\s+at /m);
  return result.out
    .split("\n")
    .filter((line) => line.startsWith("check-package: ") && !line.includes("publint"))
    .map((line) => line.slice("check-package: ".length));
}

test("the package check needs no git origin: a fork and a source archive pass with a well-formed address", async (t) => {
  assert.deepEqual(await problems(t, "git+https://github.com/another-owner/pi-example.git"), []);
});

for (const url of [
  "git+https://github.com/example/other.git",
  "git+https://example.com/example/pi-example.git",
  "git+https://github.com/pi-example.git",
  "pi-example",
])
  test(`the package check refuses the repository address ${url}`, async (t) => {
    assert.match((await problems(t, url)).join("\n"), /repository\.url must be/);
  });

/**
 * The leftover check over a jobs folder.
 * @param {import("node:test").TestContext} t
 * @param {(jobs: string) => void} fill
 */
async function leftovers(t, fill) {
  const jobs = tempDir("pi-decisions-jobs-", t);
  fill(jobs);
  return run(t, process.execPath, [join(REPO, "script", "leftovers.mjs"), "--jobs"], {
    env: { ...process.env, PI_DECISIONS_TEST_JOBS: jobs },
  });
}

test("the leftover check passes over the pool's folder of Git objects, which has no tmp", async (t) => {
  const result = await leftovers(t, (jobs) => {
    mkdirSync(join(jobs, "objects", "ab"), { recursive: true });
    mkdirSync(join(jobs, "0", "tmp"), { recursive: true });
  });
  assert.equal(result.code, 0, result.out);
});

test("the leftover check fails when a job replaced its tmp folder by a symbolic link", async (t) => {
  const elsewhere = tempDir("pi-decisions-elsewhere-", t);
  const result = await leftovers(t, (jobs) => {
    mkdirSync(join(jobs, "0"));
    symlinkSync(elsewhere, join(jobs, "0", "tmp"));
  });
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /0\/tmp/);
});
