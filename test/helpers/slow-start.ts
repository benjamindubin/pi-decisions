// A test-only extension that holds Pi's start for eight seconds while it loads, as a package does that runs a slow
// command synchronously when it loads.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function slowStart(_pi: ExtensionAPI) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000);
}
