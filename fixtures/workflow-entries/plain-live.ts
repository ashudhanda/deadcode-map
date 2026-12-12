import { plainUtil } from './plain-util';
export function plainLive() { return plainUtil(); }
export function deadExportInLive() { return 0; }
console.log(plainLive());
