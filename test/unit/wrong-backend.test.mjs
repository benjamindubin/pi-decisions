// A mistake in the settings must not send a record to a place nobody chose. The answer stays in the session, and the
// first start with usable settings saves it.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { instance, session, settle } from "../helpers/pi-session.mjs";

process.env.PI_DECISIONS_RETRY_DELAYS_MS = "1,1";

for (const [name, text] of [
  ["is not valid JSON", "{ nope"],
  ["names no usable backend", '{"backend":{"kind":"script","command":["x"],"timeoutMs":"30s"}}'],
])
  test(`with a settings file that ${name}, an answer is kept and saved once the file is right`, async () => {
    const s = session();
    const config = join(s.cwd, "settings.json");
    process.env.PI_DECISIONS_CONFIG = config;
    writeFileSync(config, String(text));
    const f = instance(s);
    await f.run("decide", "Use one region.");
    await settle();
    assert.equal(existsSync(join(s.cwd, "decisions")), false, "nothing was saved in the working folder");
    assert.match(f.notes.join("\n"), /not filed/);
    assert.match(f.notes.join("\n"), /settings\.json/);
    await f.run("decisions");
    assert.match(String(f.notes.at(-1)), /^dec-[0-9a-f]{12} .*not filed: .*settings\.json/m);
    f.stop();

    const folder = join(s.cwd, "chosen");
    writeFileSync(config, JSON.stringify({ backend: { kind: "folder", path: folder } }));
    const next = instance(s, { reason: "reload" });
    await settle();
    assert.equal(readdirSync(folder).filter((file) => file.endsWith(".md")).length, 1);
    next.stop();
  });

test("with wrong settings, /decisions still finds a record whose receipt names no backend", async () => {
  const s = session();
  const config = join(s.cwd, "settings.json");
  process.env.PI_DECISIONS_CONFIG = config;
  const f = instance(s);
  await f.run("decide", "Use one region.");
  await settle();
  f.stop();
  // A receipt that names no backend.
  for (const entry of s.entries) if (entry.customType === "pi-decisions-filed") delete entry.data.backend;
  writeFileSync(config, "{ nope");
  const next = instance(s, { reason: "reload" });
  await settle();
  await next.run("decisions");
  assert.match(String(next.notes.at(-1)), /^dec-[0-9a-f]{12} .*decisions\/.*\.md/m);
  next.stop();
});

test("a receipt that names no backend is from an unknown one: its record is read from disk and never written again", async () => {
  const s = session();
  const config = join(s.cwd, "settings.json");
  process.env.PI_DECISIONS_CONFIG = config;
  const f = instance(s);
  await f.run("decide", "Use one region.");
  await settle();
  f.stop();
  const folder = join(s.cwd, "decisions");
  const [name] = readdirSync(folder).filter((file) => file.endsWith(".md"));
  const record = readFileSync(join(folder, name), "utf8");
  for (const entry of s.entries) if (entry.customType === "pi-decisions-filed") delete entry.data.backend;
  // The backend set now is a script, which would say it ran.
  const ran = join(s.cwd, "ran");
  const script = join(s.cwd, "save.cjs");
  writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`);
  writeFileSync(config, JSON.stringify({ backend: { kind: "script", command: [process.execPath, script] } }));
  const next = instance(s, { reason: "reload" });
  await settle();
  await next.run("decisions");
  assert.match(String(next.notes.at(-1)), /^dec-[0-9a-f]{12} .*decisions\/.*\.md/m);
  assert.equal(readFileSync(join(folder, name), "utf8"), record);
  // With no file where the receipt says, it is reported as missing, not taken on the script's word.
  renameSync(join(folder, name), join(s.cwd, "moved.md"));
  await next.run("decisions");
  assert.match(String(next.notes.at(-1)), /^dec-[0-9a-f]{12} .*missing or changed/m);
  assert.equal(readFileSync(join(s.cwd, "moved.md"), "utf8"), record);
  assert.deepEqual(
    readdirSync(folder).filter((file) => file.endsWith(".md")),
    [],
  );
  assert.equal(existsSync(ran), false, "nothing is filed again");
  next.stop();
});
