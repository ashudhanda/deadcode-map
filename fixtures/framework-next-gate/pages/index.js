// No Next.js here: no package.json naming next, no next.config.*.
// A pages/ file in an ordinary repo is ordinary code, not a route.
export default function HomePage() {
  return 'home';
}

export function getServerSideProps() {
  return { props: {} };
}

export function unusedPageExport() {
  return 'never imported';
}
