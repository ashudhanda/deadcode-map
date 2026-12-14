const { forUtil } = require('./forUtil');
function forTool() { return forUtil(); }
function deadExportForTool() { return 0; }
module.exports = { forTool, deadExportForTool };
forTool();
