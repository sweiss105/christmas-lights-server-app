import { useCallback, useRef, useState } from 'react';

/**
 * When each video layer's clip started (layer id → effect time), for the preview in Blind mode,
 * where the browser plays the scene itself. A new scene starts every layer now; edits to the same
 * scene keep the layers already playing, start a new layer now, and forget removed ones.
 */
export function nextStarts(prev: Record<string, number>, layerIds: string[], now: number, reset: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of layerIds) out[id] = !reset && id in prev ? prev[id]! : now;
  return out;
}

const same = (a: Record<string, number>, b: Record<string, number>) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

/** The starts for the scene being edited in Blind, and `restart` (one layer, or all) to play from the beginning again. */
export function useVideoStarts(sceneName: string | null, layerIds: string[], now: () => number): { starts: Record<string, number>; restart(id?: string): void } {
  const ref = useRef<{ scene: string | null; starts: Record<string, number> }>({ scene: sceneName, starts: {} });
  const [, bump] = useState(0);
  const reset = ref.current.scene !== sceneName;
  const next = nextStarts(ref.current.starts, layerIds, now(), reset);
  if (reset || !same(next, ref.current.starts)) ref.current = { scene: sceneName, starts: next };
  const restart = useCallback((id?: string) => {
    const t = now();
    const cur = ref.current.starts;
    const starts: Record<string, number> = {};
    for (const k of Object.keys(cur)) starts[k] = id === undefined || id === k ? t : cur[k]!;
    ref.current = { ...ref.current, starts };
    bump((n) => n + 1);
  }, [now]);
  return { starts: ref.current.starts, restart };
}
