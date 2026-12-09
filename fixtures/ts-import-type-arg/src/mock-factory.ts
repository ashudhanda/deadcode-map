// Stand-in for vitest's vi.mock: the trigger is the call shape, not the callee.
export function mockFactory(_path: string, _factory: (original: any) => Promise<unknown>): void {}
