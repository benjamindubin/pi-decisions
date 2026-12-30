// Fit the panel around Pi's actual dock, including another package's widgets and a multi-line prompt.
// Like panel-focus.mjs, this reads the mounted component tree when Pi exposes it. The shared layout symbol works
// across copies of pi-tui. A primary transcript needs one row, not its whole scrollback; other siblings keep their
// rendered height. No component on the path to this panel is rendered here, so measuring cannot re-enter the panel.
const LAYOUT_NODE = Symbol.for("@earendil-works/pi-tui/layout-node");

/**
 * Rows this panel may draw, including its own reminder line, or undefined without a terminal height.
 * @param {any} tui
 * @param {any} panel
 * @param {number} width
 * @returns {number | undefined}
 */
export function panelHeight(tui, panel, width) {
  const height = tui?.terminal?.rows;
  if (!Number.isInteger(height) || height <= 0) return undefined;
  // Without a usable tree, allow for stock Pi's one-line prompt, footer and a transcript row.
  // Both regular and fullscreen interfaces can expose a tree, but they reserve space differently.
  let reserved = 7;
  try {
    const roots = tui.getMountedRoots?.() ?? tui.children;
    // An explicit layout keeps all dock siblings visible. Without one, Pi anchors the viewport at the end of the
    // rendered rows: preceding history scrolls away. Never render that history while measuring the panel.
    const layout = Array.isArray(roots) && roots.length === 1 && Boolean(roots[0]?.[LAYOUT_NODE]?.());
    const seen = new Set();
    /** @param {any[]} children @returns {{ siblings: any[], gap: number }[] | undefined} */
    const pathTo = (children) => {
      for (const [index, child] of children.entries()) {
        if (!child || seen.has(child)) continue;
        seen.add(child);
        const siblings = layout ? children.filter((c) => c !== child) : children.slice(index + 1);
        if (child === panel) return [{ siblings, gap: 0 }];
        const node = child[LAYOUT_NODE]?.();
        if (node?.type === "scroll") continue;
        const descendants = node?.entries
          ? node.entries
              .filter((/** @type {any} */ e) => !e.visible || e.visible({ width, height }))
              .map((/** @type {any} */ e) => e.component)
          : child.children;
        if (!Array.isArray(descendants)) continue;
        const path = pathTo(descendants);
        if (path) return [{ siblings, gap: (node?.gap ?? 0) * Math.max(0, descendants.length - 1) }, ...path];
      }
      return undefined;
    };
    const path = Array.isArray(roots) ? pathTo(roots) : undefined;
    if (path) {
      reserved = path.reduce(
        (sum, part) =>
          sum +
          part.gap +
          part.siblings.reduce((rows, sibling) => {
            const node = sibling[LAYOUT_NODE]?.();
            if (node?.type === "scroll" && node.state?.primary) return rows + 1;
            return rows + (sibling.render?.(width).length ?? 0);
          }, 0),
        layout ? 0 : 1,
      );
    }
  } catch {
    // A widget replaced during a redraw may no longer have a usable tree. The next render measures it again.
  }
  return Math.max(1, height - reserved);
}
