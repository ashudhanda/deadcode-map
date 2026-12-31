export class W {
  used() { return 'helper'; }
  deadCaller() { return this.helper(); }
  helper() { return 2; }
}
console.log(new W().used());
