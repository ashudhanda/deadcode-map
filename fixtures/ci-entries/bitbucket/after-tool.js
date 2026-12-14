const { afterUtil } = require('./afterUtil');
function afterTool() { return afterUtil(); }
function deadExportAfterTool() { return 0; }
module.exports = { afterTool, deadExportAfterTool };
afterTool();
