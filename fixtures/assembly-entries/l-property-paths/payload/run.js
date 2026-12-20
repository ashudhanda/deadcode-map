// run
function runMain() { return 'run'; }
function runDead() { return 'dead'; }
const { util } = require('./util'); util();
module.exports = { runMain, runDead };
runMain();
