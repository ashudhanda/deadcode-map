const { matrixUtil } = require('./matrixUtil');
function matrixTool() { return matrixUtil(); }
function deadExportMatrixTool() { return 0; }
module.exports = { matrixTool, deadExportMatrixTool };
matrixTool();
