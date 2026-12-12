const { util } = require('./plain-util');
function main() { return util(); }
function deadExportInLive() { return 1; }
module.exports = { main, deadExportInLive };
