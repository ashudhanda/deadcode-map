import { note } from './other.js';
export function main() {
  const deadLocalValue = 41;
  const quietLocalValue = 42;
  function deadLocalHelper() { return 1; }
  const liveLocalValue = 43;
  return note + liveLocalValue;
}
console.log(main());
