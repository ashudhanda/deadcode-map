export async function handler(event, context) {
  return { statusCode: 200, body: JSON.stringify({ nested2: true }) };
}
