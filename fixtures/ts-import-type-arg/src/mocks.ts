import { mockFactory } from './mock-factory';
import { liveFlag } from './flags';

// The umami shape: vitest's vi.mock importOriginal pattern — the first
// type argument of the generic call is an import type.
mockFactory('./flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./flags')>()),
  mocked: true,
}));

// A second failing call in the same file, targeting a module nothing
// else imports: the typeof import is its only reference.
mockFactory('./typeof-only', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./typeof-only')>()),
}));

export function mockHelper(): boolean { return liveFlag(); }
export function deadMockHelper(): number { return 2; }
