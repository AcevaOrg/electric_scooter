import { startTransition, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

const PAGE_SIZE = 200;
/** Rows drawn when a screen opens: a little more than a tall screen holds. */
const FIRST_DRAW = 40;

/**
 * Long lists draw the first rows only, with a "Show more" button for the rest: a screen with
 * thousands of table rows is slow to open, scroll and type on. Totals, search, printing and Excel
 * still use the full list; only what is drawn on screen is limited.
 *
 * A screen opens with the rows that fit on it; the rest of the first page of rows is drawn when the
 * list is scrolled near its end. Nothing is drawn in the background, so opening the next screen
 * never waits for rows nobody looked at.
 */
export function useShowMore<T>(rows: T[], pageSize = PAGE_SIZE): { visible: T[]; more: ReactNode } {
  const [limit, setLimit] = useState(pageSize);
  const [scrolled, setScrolled] = useState(false);
  const cap = scrolled ? limit : Math.min(limit, FIRST_DRAW);
  const visible = useMemo(() => (rows.length > cap ? rows.slice(0, cap) : rows), [rows, cap]);

  const watcher = useRef<IntersectionObserver | null>(null);
  const nearEnd = useCallback((el: HTMLDivElement | null) => {
    watcher.current?.disconnect();
    watcher.current = null;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setScrolled(true);
      return;
    }
    // Watched against the box that scrolls (a report's table box, else the page), so the rows are
    // drawn a little before the end comes into view.
    const root = el.closest('.overflow-auto, main');
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        startTransition(() => setScrolled(true));
      },
      { root, rootMargin: '600px 0px' }
    );
    io.observe(el);
    watcher.current = io;
  }, []);

  // Counted against the page size, not the first rows, so the button says the same once they are all drawn.
  const hidden = Math.max(0, rows.length - limit);
  const more =
    rows.length > cap && !scrolled ? (
      <div ref={nearEnd} aria-hidden className="h-px" />
    ) : hidden > 0 ? (
      <div className="border-t p-3 text-center">
        <Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + pageSize)}>
          Show more ({hidden} more)
        </Button>
      </div>
    ) : null;
  return { visible, more };
}

/** The same, for places where a hook cannot be used (a table drawn by a helper function). */
export function ShowMore<T>({ rows, pageSize, children }: { rows: T[]; pageSize?: number; children: (visible: T[], more: ReactNode) => ReactNode }) {
  const { visible, more } = useShowMore(rows, pageSize);
  return <>{children(visible, more)}</>;
}
