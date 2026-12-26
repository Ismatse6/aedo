import { useEffect } from 'react';
import { currentWord } from '../lib/player';

/** Follows the word being said. `paint` gets it each time it changes, and null when there is none. */
export function useWord(on: boolean, paint: (w: { from: number; to: number } | null) => void, deps: unknown[]) {
  useEffect(() => {
    if (!on) return paint(null);
    let raf = 0;
    let last = -1;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const w = currentWord();
      const at = w ? w.from : -1;
      if (at === last) return;
      last = at;
      paint(w);
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      paint(null);
    };
  }, [on, ...deps]);
}
