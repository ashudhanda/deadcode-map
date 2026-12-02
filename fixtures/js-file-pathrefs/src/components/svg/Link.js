// Dead: no importers, not in any barrel. Its stem 'Link' is named
// by strings elsewhere (the common/Link import, `title: 'Link'`, the
// labels.json values) — but none of those strings names THIS file by
// path, so the file is SAFE (batch 30, the umami svg/Link.tsx case).
// Anonymous default export: `export default SvgLink;` (a named
// identifier as the default) is a separate parser gap — the export
// statement counts as a reference, so the symbol gets no finding at
// all — recorded in research-backlog.md, not fixed here.
export default () => '<svg />';
