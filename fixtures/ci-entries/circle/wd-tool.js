const { wdUtil } = require('./wdUtil');
function wdTool() { return wdUtil(); }
function deadExportWdTool() { return 0; }
module.exports = { wdTool, deadExportWdTool };
wdTool();
