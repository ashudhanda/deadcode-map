import { note } from './other.js';
import { exportedCallee } from './callee.js';
function privateCaller() { return exportedCallee(); }
export function main() { return note; }
console.log(main());
