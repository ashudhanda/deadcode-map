const { blockUtil } = require('./blockUtil');
function blockTool() { return blockUtil(); }
function deadExportBlockTool() { return 0; }
module.exports = { blockTool, deadExportBlockTool };
blockTool();
