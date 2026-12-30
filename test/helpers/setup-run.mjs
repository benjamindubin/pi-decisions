// Runs setup, and the programs around it, for a test: in a throwaway home, with stand-ins for Pi and Node, without
// blocking the event loop. Each child is tied to its test's signal, so a test that ends takes its children with it.
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir, untilExit } from "./fixtures.mjs";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @param {import("node:test").TestContext} t
 * @param {string} program
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [options]
 * @returns {Promise<{ code: number | null, out: string }>}
 */
export function run(t, program, args, options = {}) {
  return new Promise((done, failed) => {
    const child = spawn(program, args, { ...options, signal: t.signal, stdio: ["ignore", "pipe", "pipe"] });
    untilExit(t, child);
    let out = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => {
        out += data;
      });
    child.on("error", failed);
    child.on("close", (code) => done({ code, out }));
  });
}

/** A stand-in Pi whose installed packages are the lines of the file beside it. */
const PI = `#!${process.execPath}
const fs = require("node:fs");
const [command, path] = process.argv.slice(2);
const list = process.argv[1] + ".packages";
fs.appendFileSync(process.argv[1] + ".calls", JSON.stringify(process.argv.slice(2)) + "\\n");
const installed = fs.existsSync(list) ? fs.readFileSync(list, "utf8").split("\\n").filter(Boolean) : [];
if (command === "list") for (const p of installed) console.log("  " + p + "\\n    " + p);
if (command === "install") fs.writeFileSync(list, [...installed, path].join("\\n"));
if (command === "remove") fs.writeFileSync(list, installed.filter((p) => p !== path).join("\\n"));
`;

/**
 * A throwaway home with a folder of stand-in programs.
 * @param {import("node:test").TestContext} t
 */
export function sandbox(t) {
  const root = realpathSync(tempDir("pi-decisions-faults-", t));
  const home = join(root, "home");
  const bin = join(root, "bin");
  for (const folder of [bin, join(home, ".claude")]) mkdirSync(folder, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  const config = join(home, ".config", "pi-decisions", "config.json");
  const record = join(home, ".local", "state", "pi-decisions", "install.json");
  const settings = join(home, ".claude", "settings.json");
  /**
   * @param {string[]} args
   * @param {{ repo?: string, env?: Record<string, string> }} [options]
   */
  const setup = (args, { repo = REPO, env = {} } = {}) =>
    run(t, process.execPath, [join(repo, "script", "setup.mjs"), ...args], {
      env: { HOME: home, PATH: bin, PI_DECISIONS_CONFIG: config, ...env },
    });
  /** Adds the stand-in Pi to the programs. */
  const withPi = () => {
    writeFileSync(join(bin, "pi"), PI);
    chmodSync(join(bin, "pi"), 0o755);
  };
  /** What the stand-in Pi was asked to change. */
  const piChanges = () =>
    existsSync(join(bin, "pi.calls"))
      ? readFileSync(join(bin, "pi.calls"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .filter((args) => ["install", "remove"].includes(args[0]))
      : [];
  /** A copy of the parts of this checkout setup runs from. @param {string} name */
  const checkout = (name) => {
    const folder = join(root, name);
    for (const part of ["script", "lib", "bin", "prompts", "messages.json"])
      cpSync(join(REPO, part), join(folder, part), { recursive: true });
    return folder;
  };
  /** A Node of its own, as a version manager keeps one, in a folder to put on PATH. @param {string} name */
  const nodeAt = (name) => {
    const folder = join(root, name);
    mkdirSync(folder);
    writeFileSync(join(folder, "node"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
    return folder;
  };
  /** @param {any} value */
  const answers = (value) => {
    const file = join(root, "answers.json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  return { root, home, bin, config, record, settings, setup, withPi, piChanges, checkout, nodeAt, answers };
}

/** Every file and link under a folder with what it holds, to show that nothing changed. @param {string} folder */
export function snapshot(folder) {
  /** @type {Record<string, string>} */
  const found = {};
  const walk = (/** @type {string} */ path) => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) found[path] = `-> ${readlinkSync(path)}`;
    else if (stat.isDirectory()) {
      found[path] = "folder";
      for (const name of readdirSync(path)) walk(join(path, name));
    } else found[path] = statSync(path).mode & 0o400 ? readFileSync(path, "utf8") : "unreadable";
  };
  walk(folder);
  return found;
}
