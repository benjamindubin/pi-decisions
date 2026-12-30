// A test-only extension: it draws "Pi has started" below the prompt when the session starts and takes the line away at
// the first prompt. Pi starts the session while it initializes its extensions, after its prompt has begun to take
// Enter as a message, so a test that waits for this line before it types never has its Enter kept in the prompt with
// "Startup is still in progress".
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";

export const STARTED = "Pi has started";

export default function startedMarker(pi: ExtensionAPI) {
  let ui: ExtensionUIContext | undefined;
  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui;
    ui.setWidget("test-started", [STARTED], { placement: "belowEditor" });
  });
  pi.on("input", () => {
    ui?.setWidget("test-started", undefined);
    return { action: "continue" };
  });
}
