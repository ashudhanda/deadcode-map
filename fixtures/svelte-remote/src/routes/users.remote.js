import { query } from '$app/server';

export const getUsers = query(async () => {
  return [];
});

export const deadUserFn = query(async () => {
  return 1;
});
