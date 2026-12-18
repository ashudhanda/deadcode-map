// Vendored loader for tree-sitter-kotlin (see ../../README.md in vendor/).
// Prefers the committed N-API prebuild; falls back to a local node-gyp build
// (build/Release) so `node-gyp rebuild` in this directory also works.
// This replaces upstream's node-gyp-build based loader so the vendored copy
// needs no extra runtime dependency.
const path = require("path");

const prebuild = path.join(
  __dirname,
  "..",
  "..",
  "prebuilds",
  `${process.platform}-${process.arch}`,
  "node.napi.node"
);

try {
  module.exports = require(prebuild);
} catch (_) {
  module.exports = require(
    path.join(__dirname, "..", "..", "build", "Release", "tree_sitter_kotlin_binding.node")
  );
}

try {
  module.exports.nodeTypeInfo = require("../../src/node-types.json");
} catch (_) {}
