export class W {
  used() { return 1; }
  #dead() { return this.#helper(); }
  #helper() { return 2; }
}
console.log(new W().used());
