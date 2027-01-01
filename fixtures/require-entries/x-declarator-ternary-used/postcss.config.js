const plugin = process.env.X ? require('./local/plugin.js') : null;
module.exports = { plugins: [plugin] };
