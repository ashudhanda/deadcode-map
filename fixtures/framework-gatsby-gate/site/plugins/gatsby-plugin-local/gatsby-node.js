const { pluginHelper } = require('./lib/plugin-helper');
exports.sourceNodes = () => { pluginHelper(); };
exports.deadPluginNodeExport = () => 1;
