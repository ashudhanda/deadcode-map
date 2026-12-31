export class Widget {
  used() { return 1; }
  helper() { return 2; }
}
export function deadFn() { return new Widget().helper(); }
