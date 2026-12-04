// Destructuring the awaited namespace object: the names come out of
// the module, so they are imports of it too.
const ns = await import('./mod-ns.js');
const { called, readVal } = ns;
console.log(called());
console.log(readVal);
