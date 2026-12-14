const { installUtil } = require('./installUtil');
function installTool() { return installUtil(); }
function deadExportInstallTool() { return 0; }
module.exports = { installTool, deadExportInstallTool };
installTool();
