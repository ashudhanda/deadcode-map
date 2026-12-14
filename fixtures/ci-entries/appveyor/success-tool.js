const { successUtil } = require('./successUtil');
function successTool() { return successUtil(); }
function deadExportSuccessTool() { return 0; }
module.exports = { successTool, deadExportSuccessTool };
successTool();
