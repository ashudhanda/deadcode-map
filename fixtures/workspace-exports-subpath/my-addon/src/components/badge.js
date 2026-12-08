// Live component: consumed ONLY via the subpath import
// `import Badge from 'my-addon-v2/components/badge'` from test-app.
// There is no src/index.js re-exporting it in this variant.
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
