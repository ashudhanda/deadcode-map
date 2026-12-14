const { plainUtil } = require('./plainUtil');
function plainTool() { return plainUtil(); }
function deadExportPlainTool() { return 0; }
module.exports = { plainTool, deadExportPlainTool };
plainTool();
