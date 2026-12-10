export async function onRequest(context) {
  return new Response(`Hello ${context.request.url}`);
}
