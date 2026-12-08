// Live service: consumed ONLY via the subpath import
// `import CartService from 'my-addon-v2/services/cart'` from test-app.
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
