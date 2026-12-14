const { deployUtil } = require('./deployUtil');
function deployTool() { return deployUtil(); }
function deadExportDeployTool() { return 0; }
module.exports = { deployTool, deadExportDeployTool };
deployTool();
