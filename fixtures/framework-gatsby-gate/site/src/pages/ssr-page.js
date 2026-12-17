export default function SsrPage() { return null; }
export async function getServerData() { return { props: {} }; }
export async function config() { return () => ({ defer: true }); }
