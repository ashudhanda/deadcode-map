export class A {
  used() { return 1; }
  deadCaller() { return this.helper(); }
  helper() { return 2; }
}
export class B {
  used() { return 3; }
  helper() { return 4; }
}
console.log(new A().used() + new B().used());
