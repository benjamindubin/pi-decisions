// The Pi packages installed on this computer, as `pi list` reports them: each source, then the folder Pi resolved it
// to. Every source counts, whatever its kind (a local path, an npm package, a Git repository or an object entry).
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

/**
 * The resolved folders in `pi list` output, in order, leaving out this package's own folder.
 * @param {string} text
 * @param {string} self
 * @returns {string[]}
 */
export function listedPackages(text, self) {
  const out = [];
  let pendingSource = "";
  for (const line of stripVTControlCharacters(text).split("\n")) {
    const m = /^ {4,}(\/.*\S)\s*$/.exec(line);
    if (m) {
      if (resolve(m[1]) !== resolve(self)) out.push(m[1]);
      pendingSource = "";
    } else if (/^ {2}\S/.test(line)) {
      if (pendingSource) throw new Error(`pi list package ${pendingSource} has no resolved folder`);
      pendingSource = line.trim();
    }
  }
  if (pendingSource) throw new Error(`pi list package ${pendingSource} has no resolved folder`);
  return out;
}

/**
 * The packages and theme of this computer's Pi, without this package. A failed list or unavailable folder throws.
 * @param {string} self
 * @returns {{ packages: string[], theme: string | undefined, agent: string }}
 */
export function installedPackages(self) {
  const agent =
    process.env.PI_CODING_AGENT_DIR || process.env.PI_DECISIONS_TEST_AGENT || join(homedir(), ".pi", "agent");
  let theme;
  try {
    theme = JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")).theme;
  } catch {}
  const list = spawnSync("pi", ["list"], {
    encoding: "utf8",
    input: "",
    timeout: 30_000,
    killSignal: "SIGKILL",
    env: { ...process.env, PI_CODING_AGENT_DIR: agent },
  });
  if (list.error || list.status !== 0 || list.signal) {
    const reason = list.error?.message ?? (list.signal ? `signal ${list.signal}` : `exit ${list.status}`);
    throw new Error(`pi list failed: ${reason}${list.stderr ? `\n${list.stderr.trim()}` : ""}`);
  }
  // Another copy of this package, such as the checkout a worktree was made from, would register the same tools twice.
  const name = (/** @type {string} */ folder) => {
    try {
      return JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).name;
    } catch {
      return undefined;
    }
  };
  const own = name(self);
  const packages = listedPackages(list.stdout, self).filter((folder) => own === undefined || name(folder) !== own);
  for (const folder of packages) {
    let isDirectory = false;
    try {
      isDirectory = statSync(folder).isDirectory();
    } catch {}
    if (!isDirectory) throw new Error(`pi list package folder is missing or not a directory: ${folder}`);
  }
  return { packages, theme, agent };
}
