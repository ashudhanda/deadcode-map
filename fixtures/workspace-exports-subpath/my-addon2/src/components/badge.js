// Live component: reached via the src/index.js re-export.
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
