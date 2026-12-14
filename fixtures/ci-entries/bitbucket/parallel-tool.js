const { parallelUtil } = require('./parallelUtil');
function parallelTool() { return parallelUtil(); }
function deadExportParallelTool() { return 0; }
module.exports = { parallelTool, deadExportParallelTool };
parallelTool();
