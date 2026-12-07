import { query } from '$app/server';

export const getStats = query(async () => {
  return {};
});

export const deadStats = query(async () => {
  return 1;
});
