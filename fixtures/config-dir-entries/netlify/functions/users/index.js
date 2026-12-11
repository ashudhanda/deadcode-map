import { formatUser } from './util.js';
export async function handler(event, context) {
  return { statusCode: 200, body: JSON.stringify(formatUser({ name: 'Ada' })) };
}
