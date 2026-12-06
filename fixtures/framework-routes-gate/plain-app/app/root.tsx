// Plain-app control (batch 59): the same path as a Remix shell, but this
// package declares no Remix dependency — so it must surface as SAFE.
export function loader() { return { ok: true }; }
export default function App() { return null; }
