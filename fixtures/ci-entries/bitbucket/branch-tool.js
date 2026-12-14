const { branchUtil } = require('./branchUtil');
function branchTool() { return branchUtil(); }
function deadExportBranchTool() { return 0; }
module.exports = { branchTool, deadExportBranchTool };
branchTool();
