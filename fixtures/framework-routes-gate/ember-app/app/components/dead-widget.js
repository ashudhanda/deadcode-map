// Ember component that is genuinely dead: nothing references it by
// name anywhere, and no route renders it. Batch 63: the resolver
// gate hides it anyway — the gate cannot tell a live component from
// a dead one, because the resolver loads components by path, never
// by import. This is the accepted cost of the gate, stated in the
// batch log; the file and its class grade KEEP, never SAFE.
import Component from '@glimmer/component';
export default class DeadWidgetComponent extends Component {}
