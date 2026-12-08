// Live component: consumed via the flat import
// `import FlatBadge from 'flat-pkg/components/badge'` from test-app.
// The flat file wins over flat-pkg/src/components/badge.js — the src/
// fallback must never re-route an import the flat layout already serves.
export default class FlatBadge {
  constructor(count) {
    this.count = count;
  }
  label() {
    return `FlatBadge ${this.count}`;
  }
}

export function liveFlatBadgeHelper(count) {
  return count > 0;
}
