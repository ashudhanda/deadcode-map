export class Widget {
  used() { return 1; }
  deadCaller() { return this.#helper() + this.publicHelper(); }
  #helper() { return 2; }
  publicHelper() { return 3; }
  neverCalled() { return 4; }
}
console.log(new Widget().used());
