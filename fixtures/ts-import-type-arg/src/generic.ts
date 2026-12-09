import { liveFlag } from './flags';

const ns = { run<T>(...args: unknown[]): unknown { return args; } };

// Chained generic call with an import type as the first type argument.
const chained = ns.run<typeof import('./flags')>();

// Multi-argument generic call: the import type is first, a plain type second.
const multi = ns.run<typeof import('./flags'), string>();

// Second-position import type: parses fine without the rewrite (control).
const second = ns.run<string, typeof import('./flags')>();

// Type annotation with an import type: parses fine without the rewrite (control).
const annotated: typeof import('./flags') | null = null;

// Awaited generic call with an import type as the first type argument.
export async function runGeneric(): Promise<unknown> {
  return (async (g: any) => g<typeof import('./flags')>())(ns.run);
}

export function genericHelper(): boolean { return liveFlag(); }
export function deadGenericHelper(): number { return 2; }
