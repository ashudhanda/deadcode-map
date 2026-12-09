import { mockFactory } from './mock-factory';
import { liveFlag } from './flags';

// The same failing call in a .tsx file.
mockFactory('./flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./flags')>()),
  mocked: true,
}));

export function tsxHelper(): boolean { return liveFlag(); }
export function deadTsxHelper(): number { return 3; }
