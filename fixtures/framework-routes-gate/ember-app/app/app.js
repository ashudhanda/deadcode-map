// Ember app entry point: the first executed module, loaded by the
// framework by path. Batch 63: deadAppExport is planted dead code
// inside a gated file — it grades KEEP (same accepted trade-off as
// the routes/ gate). The file itself has no file finding even without
// the gate (the `app` basename is an entry), but its symbols need
// the pack entryPattern — the file-vs-symbol split.
import Application from '@ember/application';
export default class App extends Application {}
export function deadAppExport() { return 7; }
