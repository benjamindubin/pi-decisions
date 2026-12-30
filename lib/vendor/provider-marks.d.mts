// Types for the shared marks file beside this one. That file is a copy that is never edited, so its types live here.

export declare const MARK_SLOT: number;
export declare const PI_SPINNER_FRAMES: string[];
export declare const PI_SPINNER_MS: number;
export declare const MARK_REDRAW_MS: number;
export declare const GLOW_RANGE: readonly [number, number];
export declare const MARK_IDS: readonly string[];
export declare function markIdFor(provider: string | undefined, model: string | undefined): string | undefined;
export declare function companyName(
  providerId: string | undefined,
  modelName: string | undefined,
  registeredName?: string,
): string;
export declare function markAt(id: string | undefined, now: number): string;
export declare function markRgb(id: string | undefined): string;
export declare function workingIndicatorFor(
  id: string | undefined,
): { frames: string[]; intervalMs: number } | undefined;
export declare function baseColors(id: string | undefined, step?: number, steps?: number): number[][];
export declare function rawFrames(id: string | undefined): string[];
