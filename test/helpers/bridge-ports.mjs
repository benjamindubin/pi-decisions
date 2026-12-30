// Paired Pi tests load the subscription bridges this computer has, but their throwaway state must never replace a live
// endpoint.
import { createServer } from "node:net";

/**
 * A port the system picks for each bridge among the packages of one throwaway Pi. A bridge's folder is pi-NAME-sub, and
 * it reads its port from PI_NAME_SUB_PORT. A bind race fails the test rather than touching a normal port.
 * @param {string[]} packages  the folders of the packages the run loads
 * @returns {Promise<Record<string, string>>}
 */
export async function isolatedBridgePorts(packages) {
  const names = packages.flatMap((folder) => /(?:^|\/)pi-([a-z0-9]+)-sub(?:\/|$)/.exec(folder)?.[1] ?? []);
  const servers = names.map(() => createServer());
  try {
    const opened = await Promise.allSettled(
      servers.map(
        (server) =>
          new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => resolve(undefined));
          }),
      ),
    );
    for (const result of opened) if (result.status === "rejected") throw result.reason;
    const ports = servers.map((server) => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("the test listener has no TCP port");
      return String(address.port);
    });
    return Object.fromEntries(names.map((name, i) => [`PI_${name.toUpperCase()}_SUB_PORT`, ports[i]]));
  } finally {
    await Promise.all(
      servers
        .filter((server) => server.listening)
        .map(
          (server) =>
            new Promise((resolve) => {
              server.close(() => resolve(undefined));
            }),
        ),
    );
  }
}
