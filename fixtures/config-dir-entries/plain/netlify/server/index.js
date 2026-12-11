export const config = { path: "/api/*", includedFiles: ["data/**"] };
export default async (req) => new Response("server-ok");
