// The shared card colors file is an unchanged copy: its sha256 matches lib/vendor/card-colors.json and the version
// this package carries.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const file = new URL("../../lib/vendor/card-colors.mjs", import.meta.url);
const record = new URL("../../lib/vendor/card-colors.json", import.meta.url);

test("the shared card colors copy's sha256 matches card-colors.json and the version this package carries", () => {
  const recorded = JSON.parse(readFileSync(record, "utf8"));
  const text = readFileSync(file);
  const digest = createHash("sha256").update(text).digest("hex");
  assert.equal(recorded.file, "card-colors.mjs");
  assert.equal(digest, recorded.sha256, "lib/vendor/card-colors.mjs differs from the recorded copy; copy both again");
  // Version 1.2.0, the first to take a package's own color for light themes (labelColor's fourth argument).
  assert.equal(recorded.version, "1.2.0");
  assert.equal(digest, "63d2a8a189740ba62e9a95081ef832e84cfd1eb7a8152b544585cb6ec84b280f");
  assert.match(text.toString("utf8"), /Shared card colors version 1\.2\.0\./);
});
