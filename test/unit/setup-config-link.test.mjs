// A config.json kept through a symbolic link stays one: setup writes to the file it leads to, and uninstall removes the
// settings path as it does a plain file.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { sandbox } from "../helpers/setup-run.mjs";

/** What the path is: the target of a link, or "a plain file". @param {string} path */
const linkAt = (path) => (lstatSync(path).isSymbolicLink() ? readlinkSync(path) : "a plain file");

for (const there of [true, false])
  test(`setup writes through a linked config.json whose file is ${there ? "there" : "not there yet"}`, async (t) => {
    const s = sandbox(t);
    const kept = join(s.home, "dotfiles", "pi-decisions.json");
    mkdirSync(dirname(kept), { recursive: true });
    if (there) writeFileSync(kept, '{ "maxQuestionLength": 700 }\n');
    mkdirSync(dirname(s.config), { recursive: true });
    symlinkSync(kept, s.config);
    const folder = join(s.home, "records");
    const run = await s.setup(["--answers", s.answers({ choice: "2", path: folder })]);
    assert.equal(run.code, 0, run.out);
    assert.equal(linkAt(s.config), kept);
    assert.deepEqual(JSON.parse(readFileSync(kept, "utf8")), {
      ...(there ? { maxQuestionLength: 700 } : {}),
      backend: { kind: "folder", path: folder },
    });
    const gone = await s.setup(["--uninstall"]);
    assert.equal(gone.code, 0, gone.out);
    assert.throws(() => lstatSync(s.config), /ENOENT/, "uninstall removes the settings path");
    assert.ok(existsSync(kept), "the file the link led to stays");
  });
