import { note } from './other.js';
export class W {
  used() { return note; }
  deadCaller() { return this.helper(); }
  helper() { return 2; }
}
console.log(new W().used());
