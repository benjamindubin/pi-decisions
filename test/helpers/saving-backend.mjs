// Script backends that keep nothing: one answers each record with a right receipt and can say something about it, the
// other one fails.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes a script and a settings file that names it. @param {string} dir @param {string} name @param {string} text */
function backend(dir, name, text) {
  const script = join(dir, `${name}.mjs`);
  writeFileSync(script, `#!${process.execPath}\n${text}`, { mode: 0o755 });
  const config = join(dir, `${name}.json`);
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [script], timeoutMs: 20000 } }));
  return config;
}

/** The settings file of a backend that fails every save. @param {string} dir */
export const failingBackend = (dir) => backend(dir, "fail", "process.exit(1);\n");

/**
 * The settings file of a backend that saves every record.
 * @param {string} dir
 * @param {string} notice  what the receipt says about the record; empty for nothing
 */
export const savingBackend = (dir, notice) =>
  backend(
    dir,
    "save",
    `let text = "";
for await (const part of process.stdin) text += part;
const { id, bytes, sha256 } = JSON.parse(text);
const receipt = { schema: "pi-decisions.receipt.v1", id, location: "/inbox/" + id, bytes, sha256 };
console.log(JSON.stringify({ ...receipt, notice: ${JSON.stringify(notice)} }));
`,
  );
