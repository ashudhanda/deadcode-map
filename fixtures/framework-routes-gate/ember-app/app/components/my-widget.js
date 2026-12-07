// Ember component: the resolver instantiates it by lookup name
// (component:my-widget), nothing imports this file. Batch 63:
// deadComponentExport is planted dead code inside a gated file — it
// grades KEEP (same accepted trade-off as the routes/ gate).
import Component from '@glimmer/component';
export default class MyWidgetComponent extends Component {}
export function deadComponentExport() { return 2; }
