const { default: plugin } = await import(`./local/plugin.js`);
module.exports = { plugins: [plugin] };
