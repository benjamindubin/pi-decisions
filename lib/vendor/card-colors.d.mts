// Types for the shared card colors beside this file. That file is a copy that is never edited, so its types live here.
import type { Color } from "@earendil-works/pi-tui";

export declare function contrastRatio(a: readonly number[], b: readonly number[]): number;
export declare const FRAME_CONTRAST: number;
export declare function frameToken(
  theme: { appearance?: string; colors?: { borderMuted?: Color } } | undefined,
): "borderMuted" | "muted";
export declare const LABEL_CONTRAST: number;
export declare function themeBackground(theme: { appearance?: string } | undefined): number[];
export declare function readableShade(rgb: readonly number[], background: readonly number[], min?: number): number[];
export declare function labelColor(
  theme: { appearance?: string } | undefined,
  own: string,
  themed?: Color,
  light?: string,
): Color | undefined;
