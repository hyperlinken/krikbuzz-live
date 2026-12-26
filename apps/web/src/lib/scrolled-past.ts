import { useCallback, useState } from 'react';

/** The height of the bar fixed to the top of the page. Must match --header in base.css. */
export const HEADER_HEIGHT = 56;

/**
 * Attach the ref to an element to learn when it has scrolled up behind the header. `offset` is
 * how far from the top of the screen that happens.
 */
export function useScrolledPast(offset: number) {
  const [past, setPast] = useState(false);
  const ref = useCallback(
    (element: Element | null) => {
      if (!element) return;
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries.at(-1);
          if (entry) setPast(!entry.isIntersecting && entry.boundingClientRect.top < offset);
        },
        { rootMargin: `-${offset}px 0px 0px 0px` },
      );
      observer.observe(element);
      return () => observer.disconnect();
    },
    [offset],
  );
  return [ref, past] as const;
}

/** Glides to an element, or goes straight there for anyone who asked for less motion. */
export function scrollToTop(element: Element | null): void {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element?.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' });
}
