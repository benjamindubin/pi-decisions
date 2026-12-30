// Finds the programs this package starts. They run in the folder the person opened, which can come from anywhere, so an
// empty or relative PATH entry would find a program inside it. Only the absolute entries of PATH count here, for the
// program itself and for whatever it starts.
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/** Where the system looks when PATH is not set, and what a program gets when PATH has no absolute entry. */
const SYSTEM_PATH = ["/usr/bin", "/bin"];

/** The absolute entries of PATH, in order. @param {Record<string, string | undefined>} env */
const absoluteEntries = (env) =>
  env.PATH === undefined ? SYSTEM_PATH : env.PATH.split(delimiter).filter((entry) => isAbsolute(entry));

/**
 * The full path of a program named without a folder, or null when no absolute entry of PATH holds it.
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function findProgram(name, env = process.env) {
  for (const entry of absoluteEntries(env)) {
    const path = join(entry, name);
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      // not here, or not to be run: the next entry may have it
    }
  }
  return null;
}

/**
 * env without the empty entries of PYTHONPATH. Python reads each one as the current folder.
 * @param {Record<string, string | undefined>} env @returns {Record<string, string | undefined>}
 */
function withoutEmptyPythonPath(env) {
  const entries = env.PYTHONPATH?.split(delimiter);
  if (!entries?.includes("")) return env;
  const { PYTHONPATH: _, ...rest } = env;
  const kept = entries.filter(Boolean).join(delimiter);
  return kept ? { ...rest, PYTHONPATH: kept } : rest;
}

/**
 * The environment for a program started in the opened folder: the same one, with only the absolute entries of PATH. An
 * empty PATH would mean the folder itself, so the system's own folders take its place.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, string | undefined>}
 */
export function programEnv(env = process.env) {
  const entries = absoluteEntries(env);
  return { ...withoutEmptyPythonPath(env), PATH: (entries.length ? entries : SYSTEM_PATH).join(delimiter) };
}
