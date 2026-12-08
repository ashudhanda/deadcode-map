// A plain function AND a class in one file: the barrel re-exports the
// function as Widget and the class as Other. Constructing Widget must
// NOT credit Other's constructor (precision negative).
export function helperFn() {
  return 'helper';
}
export class Other {
  constructor() {
    this.other = true;
  }
}
