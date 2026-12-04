// Destructuring straight from an awaited dynamic import: every name
// here is a real import of the module, exactly like require()
// destructuring — Knip 6.51.0 #2480 shape (its fixture destructures
// `Helpers` out of `await import('./dynamic-only')`).
const { called, readVal, renamed: alias, default: defFn } = await import('./mod-direct.js');
console.log(called());
console.log(readVal);
console.log(alias());
console.log(defFn());
