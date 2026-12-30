// Setup records where the pi-decisions link leads, so an uninstall run from another checkout can tell its own link from
// someone else's.
import assert from "node:assert/strict";
import { lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox } from "../helpers/setup-run.mjs";

/** Setup without Pi from one checkout, and what an uninstall from a second one needs. @param {import("node:test").TestContext} t */
async function installed(t) {
  const s = sandbox(t);
  const [first, second] = [s.checkout("first"), s.checkout("second")];
  const done = await s.setup([], { repo: first });
  assert.equal(done.code, 0, done.out);
  const link = join(s.home, ".local", "bin", "pi-decisions");
  assert.equal(readlinkSync(link), join(first, "bin", "pi-decisions"));
  const uninstall = async () => {
    const gone = await s.setup(["--uninstall"], { repo: second });
    assert.equal(gone.code, 0, gone.out);
  };
  return { s, first, second, link, uninstall };
}

test("uninstall from a second checkout removes the link an install without Pi made", async (t) => {
  const { link, uninstall } = await installed(t);
  await uninstall();
  assert.throws(() => lstatSync(link), /ENOENT/);
});

test("uninstall from a second checkout leaves a link that now leads elsewhere", async (t) => {
  const { s, link, uninstall } = await installed(t);
  const other = join(s.home, "other-tool");
  writeFileSync(other, "#!/bin/sh\n", { mode: 0o755 });
  rmSync(link);
  symlinkSync(other, link);
  await uninstall();
  assert.equal(readlinkSync(link), other);
});

/** The link as an earlier version made and recorded it, to a command file this version no longer has. @param {any} made */
function toFileThatIsGone({ s, first, link }) {
  const gone = join(first, "bin", "earlier-name.mjs");
  rmSync(link);
  symlinkSync(gone, link);
  writeFileSync(s.record, JSON.stringify({ ...JSON.parse(readFileSync(s.record, "utf8")), binTarget: gone }));
}

test("setup replaces its own link when the command file it led to has another name now", async (t) => {
  const made = await installed(t);
  toFileThatIsGone(made);
  const run = await made.s.setup([], { repo: made.first });
  assert.equal(run.code, 0, run.out);
  assert.equal(readlinkSync(made.link), join(made.first, "bin", "pi-decisions"));
  await made.uninstall();
  assert.throws(() => lstatSync(made.link), /ENOENT/);
});

test("uninstall removes setup's own link when the command file it led to is gone", async (t) => {
  const made = await installed(t);
  toFileThatIsGone(made);
  await made.uninstall();
  assert.throws(() => lstatSync(made.link), /ENOENT/);
});

test("a link that leads nowhere and is not the one setup recorded is left alone", async (t) => {
  const { s, first, link, uninstall } = await installed(t);
  const other = join(s.home, "elsewhere", "bin", "pi-decisions");
  rmSync(link);
  symlinkSync(other, link);
  const run = await s.setup([], { repo: first });
  assert.equal(run.code, 1, run.out);
  assert.match(run.out, /already exists and is not this package's command/);
  assert.equal(readlinkSync(link), other);
  await uninstall();
  assert.equal(readlinkSync(link), other);
});

test("uninstall leaves a link to this checkout's command that the person made in place of setup's", async (t) => {
  const made = await installed(t);
  toFileThatIsGone(made);
  rmSync(made.link);
  const own = join(made.first, "bin", "pi-decisions");
  symlinkSync(own, made.link);
  for (const args of [[], ["--uninstall"]]) {
    const run = await made.s.setup(args, { repo: made.first });
    assert.equal(run.code, 0, run.out);
    assert.equal(readlinkSync(made.link), own, args.join(" "));
  }
});
