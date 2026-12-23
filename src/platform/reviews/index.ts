// Review queues, the two-person rule and fraud flags (§15.5, §16).
import type { PlatformServices, ReviewService } from '../../contracts/platform.ts';
import type { PlatformReviewService, ReviewEngine } from './service.ts';

export * from './service.ts';

/** The take/release/render/decide engine behind `platform.reviews` (console review shell): `reviewEngine(ctx.platform)`. */
export function reviewEngine(platform: Pick<PlatformServices, 'reviews'>): ReviewEngine {
  const r = platform.reviews as ReviewService & Partial<PlatformReviewService>;
  if (!r.engine) throw new Error('reviewEngine: platform.reviews was not built by createPlatform');
  return r.engine;
}
