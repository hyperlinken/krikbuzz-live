import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useState } from 'react';

const kept = new Map<string, unknown>();

/** Like useState, but the value is still there when the component comes back in this visit. */
export function useKeptState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  useEffect(() => {
    kept.set(key, value);
  }, [key, value]);
  return [value, setValue];
}
