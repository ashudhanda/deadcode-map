import { getUsers } from './users.remote.js';

export async function load() {
  return { users: await getUsers() };
}
