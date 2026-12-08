// Namespace construction WITHOUT a barrel: does `new ns.Badge()`
// credit the constructor at all?
import * as badgeNs from '../lib/badge.js';
import * as mixedNs from '../lib/mixed.js';
export const nsDirect = {
  badge: new badgeNs.Badge(7),
  other: new mixedNs.Other(),
};
