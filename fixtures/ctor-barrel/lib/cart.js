// Live class: named export, constructed via the barrel as Cart2.
export class CartService {
  constructor() {
    this.items = [];
  }
  add(item) {
    this.items.push(item);
  }
}
