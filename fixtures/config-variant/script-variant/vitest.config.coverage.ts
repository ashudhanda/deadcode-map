import { covUtil } from './covUtil';
function localHelper() { return 1; }
export function exportedHelper() { return covUtil(); }
export default { plugins: [{ name: 'cov', resolveId(id) { return id; } }], value: covUtil() };
