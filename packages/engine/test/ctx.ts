import type { EffectContext } from '../src/effects.js';

/** A context for calling `def.create(params, layout, ctx)` directly in tests. */
export const testCtx: EffectContext = { media: { video: () => undefined }, layerId: 'test', start: () => 0 };
