module.exports = { plugins: [process.env.X ? require('./local/plugin.js') : null] };
