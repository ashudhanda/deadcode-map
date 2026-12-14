const { greet } = require('./util');
exports.handler = async () => greet();
exports.deadExport = () => 1;
