import { note } from './other.js';
export class Widget {
  liveMethod() { return note; }
  deadPublicMethod() { return 1; }
  #deadPrivateMethod() { return 2; }
}
console.log(new Widget().liveMethod());
