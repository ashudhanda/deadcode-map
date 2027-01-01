module.exports = { apps: [{ script: './src/index.js' }], deploy: { production: { 'post-deploy': 'node src/runner.js' } } };
