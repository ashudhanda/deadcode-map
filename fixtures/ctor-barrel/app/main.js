// Consumer: every live shape constructed through a barrel. This file is
// the fixture entry (package.json main + basename main), and it pulls in
// the other consumers so they are reachable too.
import { Badge as Badge2, CartService as Cart2, Star as Star2 } from '../lib/index.js';
import Plain2 from '../lib/index.js';
import { Widget, Other as Other2 } from '../lib/index2.js';
import * as lib from '../lib/index.js';
import { Dead as Dead2 } from '../lib/index3.js';
import './ns-direct.js';
import './cjs.js';
import './fn-only.js';
import './cjs-only.js';

export const built = {
  badge2: new Badge2(1),
  cart2: new Cart2(),
  plain2: new Plain2(),
  star2: new Star2(),
  widget: new Widget(),
  other2: new Other2(),
  nsBadge: new lib.Badge(5),
  nsStar: new lib.Star(),
};
void Dead2;
