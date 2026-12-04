// Control: require() destructuring — already credited before this fix.
const { called, readVal } = require('./mod-require.js');
console.log(called());
console.log(readVal);
