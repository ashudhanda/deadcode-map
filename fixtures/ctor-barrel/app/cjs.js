// CommonJS consumer: destructured require through the barrel.
const { Badge } = require('../lib/index.js');
module.exports = { cjsBadge: new Badge(9) };
