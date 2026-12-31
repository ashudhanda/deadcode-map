export class W {
  used() { return this.helper(); }
  helper() { return 2; }
}
console.log(new W().used());
