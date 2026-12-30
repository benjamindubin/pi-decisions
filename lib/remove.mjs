// Moving aside a record the decision model filed that was not a decision. The record is never deleted: it moves into a
// "removed" folder beside it, keeping its name and bytes, and the new place is returned so the person is told where.
import { existsSync, linkSync, mkdirSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { msg } from "./messages.mjs";

export const REMOVED_FOLDER = "removed";

/** @param {unknown} error */
const text = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Moves the record into the removed folder beside it and returns where it went. A name already taken there is refused,
 * so nothing is overwritten. The move completes or leaves the record where it was: when the record cannot leave its
 * folder after the link is made, the link is taken back, so a later move works once the cause is repaired. If that
 * fails too, the error says the record is in both places and which copy to delete.
 * @param {string} location  the record's path, from its receipt
 * @param {{ link: (from: string, to: string) => void, unlink: (path: string) => void }} [fs]  the two file operations;
 *   tests replace them
 */
export function moveAside(location, fs = { link: linkSync, unlink: unlinkSync }) {
  if (!existsSync(location)) throw new Error(msg("files", "noRecord", { path: location }));
  const folder = join(dirname(location), REMOVED_FOLDER);
  mkdirSync(folder, { recursive: true });
  const target = join(folder, basename(location));
  // A hard link then an unlink moves the file without ever replacing one already at the target.
  try {
    fs.link(location, target);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw new Error(msg("files", "nameTaken", { folder, name: basename(location) }));
    throw error;
  }
  try {
    fs.unlink(location);
  } catch (error) {
    try {
      fs.unlink(target);
    } catch (undoError) {
      throw new Error(
        msg("files", "inBothPlaces", {
          folder: dirname(location),
          error: text(error),
          copy: target,
          copyError: text(undoError),
          path: location,
        }),
      );
    }
    throw new Error(msg("files", "notRemoved", { folder: dirname(location), error: text(error) }));
  }
  return target;
}
