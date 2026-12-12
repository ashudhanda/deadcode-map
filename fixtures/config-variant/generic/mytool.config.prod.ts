import { prodUtil } from './prodUtil';
function localHelper() { return 1; }
export function exportedHelper() { return prodUtil(); }
export default { plugins: [{ name: 'prod', resolveId(id) { return id; } }], value: prodUtil() };
