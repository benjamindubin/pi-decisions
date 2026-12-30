import assert from "node:assert/strict";
import { test } from "node:test";
import { isolatedBridgePorts } from "../helpers/bridge-ports.mjs";

test("a paired Pi gets a port of its own for each installed bridge, without changing the parent environment", async () => {
  const before = { ...process.env };
  const ports = await isolatedBridgePorts([
    "/packages/pi-claude-sub",
    "/npm/node_modules/pi-example-sub",
    "/packages/pi-subject",
    "/packages/another-package",
  ]);
  assert.deepEqual(Object.keys(ports).sort(), ["PI_CLAUDE_SUB_PORT", "PI_EXAMPLE_SUB_PORT"]);
  assert.notEqual(ports.PI_CLAUDE_SUB_PORT, ports.PI_EXAMPLE_SUB_PORT);
  for (const port of Object.values(ports)) assert.ok(Number.isInteger(Number(port)) && Number(port) > 0);
  assert.deepEqual({ ...process.env }, before);
});

test("a Pi with no bridge gets no port", async () => {
  assert.deepEqual(await isolatedBridgePorts([]), {});
});
