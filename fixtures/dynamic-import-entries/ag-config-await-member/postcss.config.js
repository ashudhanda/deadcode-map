module.exports = async () => ({ plugins: [(await import('./local/plugin.js')).default] });
