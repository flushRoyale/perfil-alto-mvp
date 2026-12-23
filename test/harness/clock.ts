// Fake clock for tests (§21.1): default start 2026-10-12T14:00:00.000Z (10:00 La Paz).
import { FakeClock } from '../../src/platform/clock/index.ts';

export { FakeClock };
export const DEFAULT_TEST_START = '2026-10-12T14:00:00.000Z';

export function createFakeClock(start: string = DEFAULT_TEST_START): FakeClock {
  return new FakeClock(start);
}
