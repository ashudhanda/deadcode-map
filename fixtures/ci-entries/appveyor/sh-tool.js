const { shUtil } = require('./shUtil');
function shTool() { return shUtil(); }
function deadExportShTool() { return 0; }
module.exports = { shTool, deadExportShTool };
shTool();
