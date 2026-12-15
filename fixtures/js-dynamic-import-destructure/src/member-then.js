// The .then() forms of a dynamic import (batch 112): the namespace
// arrives as a callback parameter, member-read or destructured there.
const thenVal = 99;
import('./mod-member-then.js').then((m) => { console.log(thenVal, m.thenVal); });
import('./mod-member-then.js').then(({ thenDestructured }) => { console.log(thenDestructured); });
const p = import('./mod-member-promise.js');
const promiseVal = 99;
p.then((m) => console.log(promiseVal, m.promiseVal));
// Computed member reads name the same member as the dot form.
const compNs = await import('./mod-member-computed.js');
console.log(compNs['compVal'], compNs[`compTpl`]);
// Array-destructured Promise.all of dynamic imports (the NestJS
// repl.ts shape): each element destructures one namespace.
const [{ promiseAllVal }] = await Promise.all([import('./mod-member-promise-all.js')]);
console.log(promiseAllVal);
