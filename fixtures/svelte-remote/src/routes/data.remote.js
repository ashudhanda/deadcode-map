import { query, form, command } from '$app/server';

export const getPosts = query(async () => {
  return [];
});

export const createPost = form(async () => {});

export const deletePost = command(async () => {});

export const deadRemote = query(async () => {
  return 1;
});
