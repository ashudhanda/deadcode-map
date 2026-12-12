import { pwUtil } from './pwUtil';
function localHelper() { return 1; }
export function exportedHelper() { return pwUtil(); }
export default { plugins: [{ name: 'pw', resolveId(id) { return id; } }], value: pwUtil() };
