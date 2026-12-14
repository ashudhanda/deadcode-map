const { jobUtil } = require('./jobUtil');
function jobTool() { return jobUtil(); }
function deadExportJobTool() { return 0; }
module.exports = { jobTool, deadExportJobTool };
jobTool();
