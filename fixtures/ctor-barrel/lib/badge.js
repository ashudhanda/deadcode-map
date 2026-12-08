// Live class: default export, constructed via the barrel as Badge2.
export default class Badge {
  constructor(count) {
    this.count = count;
  }
  label() {
    return `Badge ${this.count}`;
  }
}
