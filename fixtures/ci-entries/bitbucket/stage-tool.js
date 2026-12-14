const { stageUtil } = require('./stageUtil');
function stageTool() { return stageUtil(); }
function deadExportStageTool() { return 0; }
module.exports = { stageTool, deadExportStageTool };
stageTool();
