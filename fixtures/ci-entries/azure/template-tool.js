const { templateUtil } = require('./templateUtil');
function templateTool() { return templateUtil(); }
function deadExportTemplateTool() { return 0; }
module.exports = { templateTool, deadExportTemplateTool };
templateTool();
