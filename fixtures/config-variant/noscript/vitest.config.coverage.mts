import { orphanUtil } from './orphanUtil';
function localHelper() { return 1; }
export function exportedHelper() { return orphanUtil(); }
export default { plugins: [{ name: 'orphan', resolveId(id) { return id; } }], value: orphanUtil() };
