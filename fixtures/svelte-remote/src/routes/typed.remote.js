import { query } from '$app/server';

export const getTyped = query(async () => {
  return {};
});

export const deadTyped = query(async () => {
  return 1;
});
