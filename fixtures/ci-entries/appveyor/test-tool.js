const { testUtil } = require('./testUtil');
function testTool() { return testUtil(); }
function deadExportTestTool() { return 0; }
module.exports = { testTool, deadExportTestTool };
testTool();
