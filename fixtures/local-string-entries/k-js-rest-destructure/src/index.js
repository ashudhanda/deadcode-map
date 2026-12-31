import { note, data } from './other.js';
export function main() {
  const { shareThing, ...rest } = data;
  return note + rest.keep;
}
console.log(main());
