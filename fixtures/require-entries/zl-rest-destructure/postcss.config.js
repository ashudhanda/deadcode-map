const { ...rest } = require('./local/plugin.js');
module.exports = { plugins: [rest.plugin] };
