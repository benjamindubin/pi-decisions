#!/usr/bin/env node
// Fails when anything is left in the temporary folder the tests ran with, naming each thing left.
//
//   node script/leftovers.mjs --jobs
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

if (process.argv[2] !== "--jobs") {
  console.error("usage: node script/leftovers.mjs --jobs");
  process.exit(2);
}
// The pool names ordinary leftovers. Retain the independent check that an unreadable
// folder is not mistaken for an empty one, including after a stopped run.
const jobs = process.env.PI_DECISIONS_TEST_JOBS;
if (!jobs) throw new Error("script/test did not set the jobs folder");
for (const entry of readdirSync(jobs, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const tmp = join(jobs, entry.name, "tmp");
  const kind = kindOf(tmp);
  // The pool's folder of Git objects is beside the jobs and has no tmp.
  if (kind === "none") continue;
  if (kind === "other") {
    console.error(`A job replaced its temporary folder with a link or a file: ${tmp}`);
    process.exitCode = 1;
  } else check(tmp);
}

/** @param {string} path */
function kindOf(path) {
  try {
    return lstatSync(path).isDirectory() ? "folder" : "other";
  } catch (error) {
    // One that cannot be looked at is checked as a folder, which then says it cannot be listed.
    return /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT" ? "none" : "folder";
  }
}

/** @param {string} folder */
function check(folder) {
  /** @type {string[]} */
  let left;
  try {
    left = readdirSync(folder);
  } catch (error) {
    // A folder that cannot be listed may hold anything: the check fails.
    console.error(
      `The tests' temporary folder cannot be listed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
    return;
  }
  if (left.length) {
    console.error(`The tests left ${left.length} thing${left.length === 1 ? "" : "s"} in their temporary folder:`);
    for (const name of left) console.error(`  ${name}`);
    process.exitCode = 1;
  }
}
