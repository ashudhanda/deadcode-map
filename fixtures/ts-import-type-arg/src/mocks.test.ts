import { mockFactory } from './mock-factory';
import { liveFlag } from './flags';

// The faithful umami shape: the same failing call in a test file.
mockFactory('./flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./flags')>()),
  mocked: true,
}));

export function testMockHelper(): boolean { return liveFlag(); }
export function deadTestMockHelper(): number { return 2; }
