function karmaHelper() { return ['progress']; }

module.exports = function (config) {
  config.set({ frameworks: ['jasmine'], reporters: karmaHelper() });
};
