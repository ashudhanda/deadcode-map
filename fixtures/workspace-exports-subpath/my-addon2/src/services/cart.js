// Live service: reached via the src/index.js re-export.
export default class CartService {
  constructor() {
    this.items = [];
  }
  add(item) {
    this.items.push(item);
  }
}

// PLANTED DEAD inside a live file.
export function deadCartHelper() {
  return 'never';
}
