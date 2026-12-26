import { useSyncExternalStore } from 'react';

const wide = window.matchMedia('(min-width: 1000px)');

/** True when there is room for the match and the side rail next to each other. */
export const useIsWide = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      wide.addEventListener('change', listener);
      return () => wide.removeEventListener('change', listener);
    },
    () => wide.matches,
  );
