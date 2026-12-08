// PLANTED DEAD (control): imported as `noexports-pkg/utils/helper` from
// test-app, but the package declares no `exports` map, so the import
// cannot resolve to src/ and this file stays unimported. It grades SAFE
// (not library REVIEW — without an exports map the package is not a
// published library), which is the sharpest proof the fallback did not fire.
export function helper() {
  return 'dead';
}
