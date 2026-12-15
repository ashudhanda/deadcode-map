// Non-call member reads of a dynamic-import namespace (batch 112).
// Each live name is ALSO used bare in this file, which used to lose
// the member read in the graph's references-minus-bare inference:
// `extra.extra` is the SST infra shape (`const extra = await
// import('./infra/extra'); extra.extra` graded SAFE).
const extra = await import('./mod-member-same.js');
console.log({ extra: extra.extra });
const bareNs = await import('./mod-member-bare.js');
const bareVal = 99;
console.log(bareVal, bareNs.bareVal);
const optNs = await import('./mod-member-optional.js');
const optVal = 99;
console.log(optVal, optNs?.optVal);
let assignNs;
assignNs = await import('./mod-member-assign.js');
const assignVal = 99;
console.log(assignVal, assignNs.assignVal);
const directVal = 99;
console.log(directVal, (await import('./mod-member-direct.js')).directVal);
