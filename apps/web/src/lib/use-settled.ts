import { useEffect, useState } from 'react';

const DELAY_MS = 250;

/** The value once it has stopped changing, so that typing does not send a request per key. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}
