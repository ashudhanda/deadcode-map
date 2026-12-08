// Precision negative, isolated: a function and a class share this file.
// The barrel re-exports ONLY the function as Widget2, and the consumer
// constructs ONLY Widget2. Other2's constructor must stay REVIEW —
// constructing the function must not credit the co-located class.
export function helperFn2() {
  return 'helper2';
}
export class Other2 {
  constructor() {
    this.other2 = true;
  }
}
