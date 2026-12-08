// Live service: consumed ONLY via the subpath import
// `import PlainCartService from 'plain-addon/services/cart'` from test-app.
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
