// Types for @xoong/core/internals: shared observers and the frame loop. Internal to the xoong packages, not part of the public API.

/** Call `fn` with each intersection entry of `el`; one IntersectionObserver per root margin. Returns a function that stops it. */
export function intersect(el: Element, fn: (entry: IntersectionObserverEntry) => void, opts?: { margin?: string; signal?: AbortSignal }): () => void;
/** Call `fn` when `el` changes size (one shared ResizeObserver). Returns a function that stops it. */
export function resized(el: Element, fn: (entry: ResizeObserverEntry) => void, signal?: AbortSignal): () => void;
/** Call `fn(time)` on every animation frame from one shared loop that stops while the document is hidden. Returns a function that stops it. */
export function frame(fn: (time: number) => void, signal?: AbortSignal): () => void;
/** The number in a custom property of `el` (NaN when it is not set). */
export function cssNumber(el: Element, name: string): number;
