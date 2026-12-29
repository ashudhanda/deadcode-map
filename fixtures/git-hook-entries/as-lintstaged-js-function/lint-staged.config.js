module.exports = { '*.js': (files) => `node ci/runner.js ${files.join(' ')}` };
