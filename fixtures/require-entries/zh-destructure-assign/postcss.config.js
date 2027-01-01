let plugin;
({ default: plugin } = require('./local/plugin.js'));
module.exports = { plugins: [plugin] };
