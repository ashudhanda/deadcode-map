export const config = { path: "/api/*" };
export default async (req: Request) => new Response("server-ok");
