// live
function liveMain() { return 'live'; }
function liveDead() { return 'dead'; }
const { util } = require('./util'); util();
module.exports = { liveMain, liveDead };
liveMain();
