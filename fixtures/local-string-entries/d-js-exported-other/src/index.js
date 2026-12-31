import { note } from './other.js';
export function deadExportedHelper() { return 1; }
export function main() { return note; }
console.log(main());
