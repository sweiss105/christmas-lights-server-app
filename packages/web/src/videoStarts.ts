import { useCallback, useEffect, useRef, useState } from 'react';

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
  const [state, setState] = useState<{ scene: string | null; starts: Record<string, number> }>({ scene: sceneName, starts: {} });
  const key = layerIds.join('\n');
  const nowRef = useRef(now);
  useEffect(() => { nowRef.current = now; });
  // Settled after the render: a new scene starts every layer, edits keep the ones playing.
  useEffect(() => {
    setState((cur) => {
      const starts = nextStarts(cur.starts, key ? key.split('\n') : [], nowRef.current(), cur.scene !== sceneName);
      return cur.scene === sceneName && same(starts, cur.starts) ? cur : { scene: sceneName, starts };
    });
  }, [sceneName, key]);
  const restart = useCallback((id?: string) => {
    setState((cur) => {
      const t = nowRef.current();
      const starts: Record<string, number> = {};
      for (const k of Object.keys(cur.starts)) starts[k] = id === undefined || id === k ? t : cur.starts[k]!;
      return { ...cur, starts };
    });
  }, []);
  return { starts: state.starts, restart };
}
