// Remix app shell (batch 59): the framework renders the default export
// for every route; nothing in the repo imports this file. The Nav import
// below is the reachability test — Nav is imported only by root.tsx,
// so it must stay live only because root.tsx is a framework entry.
import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "@remix-run/react";
import { Nav } from "./components/Nav";
export function links() { return []; }
export function loader() { return { ok: true }; }
export default function App() {
  return (
    <html lang="en">
      <head><Meta /><Links /></head>
      <body><Nav /><Outlet /><ScrollRestoration /><Scripts /></body>
    </html>
  );
}
export function ErrorBoundary() { return null; }
