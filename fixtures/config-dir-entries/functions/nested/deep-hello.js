export async function onRequestGet(context) {
  return new Response(`Deep ${context.request.url}`);
}
