// Dead: no importers, not in any barrel. Its stem 'Link' is named
// by strings elsewhere (the common/Link import, `title: 'Link'`, the
// labels.json values) — but none of those strings names THIS file by
// path, so the file is SAFE (batch 30, the umami svg/Link.tsx case).
// The symbol is a named default export: `export default SvgLink;`
// marks the definition exported + isDefault (batch 32) instead of
// counting as a use, so it grades REVIEW like any other exported
// symbol that no file imports.
function SvgLink() { return '<svg />'; }
export default SvgLink;
