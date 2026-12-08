// Build-time entry for the v2 addon: the published package's main.
// Consumers never import this file directly.
module.exports = require('@embroider/addon-shim').addonV1Shim(__dirname);
