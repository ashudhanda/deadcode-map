const { pwshUtil } = require('./pwshUtil');
function pwshTool() { return pwshUtil(); }
function deadExportPwshTool() { return 0; }
module.exports = { pwshTool, deadExportPwshTool };
pwshTool();
