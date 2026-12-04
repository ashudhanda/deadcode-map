// Control: namespace member access through a dynamic import —
// already credited before this fix via the graph's member-use channel.
const ns = await import('./mod-member.js');
console.log(ns.called());
console.log(ns.readVal);
