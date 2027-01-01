const { pluginHelper } = require('../src/helper.js');
function plugin() { return pluginHelper(); }
function extra() { return 3; }
module.exports = { plugin, extra };
