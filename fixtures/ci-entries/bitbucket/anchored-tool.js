const { anchoredUtil } = require('./anchoredUtil');
function anchoredTool() { return anchoredUtil(); }
function deadExportAnchoredTool() { return 0; }
module.exports = { anchoredTool, deadExportAnchoredTool };
anchoredTool();
