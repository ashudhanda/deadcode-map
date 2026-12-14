const { whenUtil } = require('./whenUtil');
function whenTool() { return whenUtil(); }
function deadExportWhenTool() { return 0; }
module.exports = { whenTool, deadExportWhenTool };
whenTool();
