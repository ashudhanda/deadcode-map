// Dead except that config.json names its exported symbol by bare
// name. The symbol loop is deliberately UNCHANGED by batch 30: a
// config naming a handler is a real dynamic reference to the symbol,
// so the file stays REVIEW (the safety net for config-driven code).
export function wired() { return 'wired'; }
