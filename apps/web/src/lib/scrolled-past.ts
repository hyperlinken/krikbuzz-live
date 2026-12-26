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

/**
 * Attach the ref to a side column to tell its styles where it starts, as `--top`. They can then
 * end it at the bottom of the screen whether or not the page has scrolled.
 */
export const trackTop = (element: HTMLElement | null) => {
  if (!element) return;
  const track = () =>
    element.style.setProperty('--top', `${element.getBoundingClientRect().top}px`);
  // The page above the column can grow without any scrolling.
  const observer = new ResizeObserver(track);
  observer.observe(document.body);
  window.addEventListener('scroll', track, { passive: true });
  window.addEventListener('resize', track);
  return () => {
    observer.disconnect();
    window.removeEventListener('scroll', track);
    window.removeEventListener('resize', track);
  };
};

/** Glides to an element, or goes straight there for anyone who asked for less motion. */
export function scrollToTop(element: Element | null): void {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element?.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' });
}
