import { unitUtil } from './unitUtil';
function localHelper() { return 1; }
export function exportedHelper() { return unitUtil(); }
export default { plugins: [{ name: 'unit', resolveId(id) { return id; } }], value: unitUtil() };
