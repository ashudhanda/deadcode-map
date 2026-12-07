// Ember controller: the resolver instantiates it by lookup name
// (controller:application), nothing imports this file. Batch 63:
// deadControllerExport is planted dead code inside a gated file —
// it grades KEEP (same accepted trade-off as the routes/ gate).
import Controller from '@ember/controller';
export default class ApplicationController extends Controller {}
export function deadControllerExport() { return 3; }
