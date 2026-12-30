import { P } from './p';
const p: P = { transform(v: string) { return v; } };
console.log(p.transform('x'));
