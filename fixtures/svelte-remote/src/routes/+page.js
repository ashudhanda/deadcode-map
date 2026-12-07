import { getStats } from './stats.remote';

export async function load() {
  return { stats: await getStats() };
}
