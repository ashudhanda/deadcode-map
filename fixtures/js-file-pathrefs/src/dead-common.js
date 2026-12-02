// Dead: an unexported function named `common`. The entry point's
// import specifier './components/common/Link.js' carries the token
// `common`, but an import specifier is not a free string mention
// (batch 31) — the import graph owns it, so it must not keep this
// symbol (or this file) alive.
function common() { return 'common'; }
module.exports = {};
