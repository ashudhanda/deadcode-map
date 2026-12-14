const { beforeUtil } = require('./beforeUtil');
function beforeTool() { return beforeUtil(); }
function deadExportBeforeTool() { return 0; }
module.exports = { beforeTool, deadExportBeforeTool };
beforeTool();
