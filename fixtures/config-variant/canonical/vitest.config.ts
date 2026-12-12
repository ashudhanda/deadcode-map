import { canonUtil } from './canonUtil';
function localHelper() { return 1; }
export function exportedHelper() { return canonUtil(); }
export default { plugins: [{ name: 'canon', resolveId(id) { return id; } }], value: canonUtil() };
