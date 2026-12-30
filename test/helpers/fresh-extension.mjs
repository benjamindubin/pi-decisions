// Loads the extension again, as at a /reload, and stricter than Pi. Pi clears its extension cache at a reload and loads
// each extension with jiti and `moduleCache: false`: the extension's TypeScript entry is evaluated again, while the
// .mjs modules it imports come from Node's module cache and are shared with the instance before. This helper evaluates
// the entry and every module of this package again on purpose, which today's Pi does not do for .mjs files: then a
// test fails when anything kept across a reload depends on which module instance made it, so the package keeps
// working if Pi, or a module's file type, changes. The packages Pi provides to every
// extension stay shared, as in Pi. test/integration/terminal-reload.test.mjs runs a reload in the real Pi.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const pi = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
// The jiti that Pi itself uses.
const { createJiti } = await import(createRequire(pi).resolve("jiti"));
const EXTENSION = fileURLToPath(new URL("../../extensions/decisions.ts", import.meta.url));
const SHARED = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui", "typebox"];

/** The extension's factory from a new module instance of it and of every module of its own that it imports. */
export function freshExtension() {
  return createJiti(import.meta.url, { moduleCache: false, nativeModules: SHARED })(EXTENSION).default;
}
