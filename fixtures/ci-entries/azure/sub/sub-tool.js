const { subUtil } = require('./subUtil');
function subTool() { return subUtil(); }
function deadExportSubTool() { return 0; }
module.exports = { subTool, deadExportSubTool };
subTool();
