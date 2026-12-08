// PLANTED DEAD (control): the same module path exists as a flat file
// (flat-pkg/components/badge.js), which the import resolves to. The
// src/ fallback must not also claim this file — it stays unimported.
export default class SrcBadge {
  constructor(count) {
    this.count = count;
  }
  label() {
    return `SrcBadge ${this.count}`;
  }
}

export function deadSrcBadgeHelper(count) {
  return count > 0;
}
