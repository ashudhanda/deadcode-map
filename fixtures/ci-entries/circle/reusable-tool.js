const { reusableUtil } = require('./reusableUtil');
function reusableTool() { return reusableUtil(); }
function deadExportReusableTool() { return 0; }
module.exports = { reusableTool, deadExportReusableTool };
reusableTool();
