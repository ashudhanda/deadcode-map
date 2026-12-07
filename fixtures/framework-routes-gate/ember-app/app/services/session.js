// Ember service: the resolver instantiates it by lookup name
// (service:session), nothing imports this file. Batch 63:
// deadServiceExport is planted dead code inside a gated file — it
// grades KEEP (same accepted trade-off as the routes/ gate).
import Service from '@ember/service';
export default class SessionService extends Service {}
export function deadServiceExport() { return 4; }
