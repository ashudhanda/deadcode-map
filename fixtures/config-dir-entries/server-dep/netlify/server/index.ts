export const config = { path: "/api/*", includedFiles: ["seed/**"] };
export default async (req: Request) => new Response("server-ok");
