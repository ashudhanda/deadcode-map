export default class Cart {
  constructor() { this.items = []; }
  add(item) { this.items.push(item); }
}
export const CART_KEY = 'cart';
