import { note, register } from './other';
@register
class DeadDecoratedClass { ping() { return 1; } }
export function main(): string { return note; }
console.log(main());
