// genAssets
function genAssetsMain() { return 'genAssets'; }
function genAssetsDead() { return 'dead'; }
const { assetUtil } = require('./asset-util'); assetUtil();
module.exports = { genAssetsMain, genAssetsDead };
genAssetsMain();
