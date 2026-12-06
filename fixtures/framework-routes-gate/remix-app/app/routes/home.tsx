// Remix route module: the framework renders the default export and
// calls loader, nothing imports this file.
export default function Home() { return null; }
export function loader() { return { ok: true }; }
