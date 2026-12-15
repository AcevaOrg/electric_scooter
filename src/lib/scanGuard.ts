/**
 * Tells a barcode or QR scanner's typing from a person's: a scanner types many characters a few
 * milliseconds apart and then presses Enter. Used by number boxes, so a scan that lands in a price
 * or amount box (the cursor was in the wrong place) is not taken as an amount.
 */
export const SCAN_MIN_CHARS = 6;
/** People type more than 60 ms apart even when fast; scanners well under 35 ms. */
export const SCAN_MAX_GAP_MS = 35;

export interface ScanGuard {
  /** A character key at `now` (ms). Returns true when it starts a new run of typing. */
  key(now: number): boolean;
  /** Enter at `now`: whether the run before it was a scan. Starts over either way. */
  enter(now: number): boolean;
}

export function createScanGuard(): ScanGuard {
  let last = -Infinity;
  let chars = 0;
  return {
    key(now) {
      const fresh = now - last > SCAN_MAX_GAP_MS;
      if (fresh) chars = 0;
      chars++;
      last = now;
      return fresh;
    },
    enter(now) {
      const scan = chars >= SCAN_MIN_CHARS && now - last <= SCAN_MAX_GAP_MS * 3;
      chars = 0;
      last = -Infinity;
      return scan;
    },
  };
}
