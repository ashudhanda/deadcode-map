// require() member read with a same-named local, `ns.default`, and
// the precision control (batch 112): an object-literal key writes a
// key, it reads no member — controlVal must stay SAFE.
const reqMod = require('./mod-member-req.js');
const reqVal = 99;
console.log(reqVal, reqMod.reqVal);
const defNs = await import('./mod-member-default.js');
const defMemberFn = 99;
console.log(defMemberFn, defNs.default);
import './mod-member-control.js';
const o = { controlVal: 99 };
console.log(o);
