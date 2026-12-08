// Live component: consumed ONLY via the subpath import
// `import PlainBadge from 'plain-addon/components/badge'` from test-app.
export default class Badge {
  constructor(count) {
    this.count = count;
  }
  label() {
    return `Badge ${this.count}`;
  }
}

export function liveBadgeHelper(count) {
  return count > 0;
}
