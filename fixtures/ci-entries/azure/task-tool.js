const { taskUtil } = require('./taskUtil');
function taskTool() { return taskUtil(); }
function deadExportTaskTool() { return 0; }
module.exports = { taskTool, deadExportTaskTool };
taskTool();
