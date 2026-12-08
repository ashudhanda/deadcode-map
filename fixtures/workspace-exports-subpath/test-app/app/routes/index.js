// The consuming app: v2 addons are imported by package name, exactly as
// the blueprint documents (`import Badge from 'my-addon-v2/components/badge'`).
// my-addon-v2 and plain-addon are consumed by SUBPATH only; my-addon2-v2 by its
// bare package name (its src/index.js re-exports the public API).
import Badge from 'my-addon-v2/components/badge';
import { formatDate } from 'my-addon-v2/utils/format-date';
import CartService from 'my-addon-v2/services/cart';
import { Badge as Badge2, formatDate as formatDate2, CartService as CartService2 } from 'my-addon2-v2';
import PlainBadge from 'plain-addon/components/badge';
import { formatDate as plainFormatDate } from 'plain-addon/utils/format-date';
import PlainCartService from 'plain-addon/services/cart';
import FlatBadge from 'flat-pkg/components/badge';
import { helper } from 'noexports-pkg/utils/helper';

export default class IndexRoute {
  model() {
    return {
      badge: new Badge(3),
      date: formatDate(new Date()),
      cart: new CartService(),
      badge2: new Badge2(1),
      date2: formatDate2(new Date()),
      cart2: new CartService2(),
      plainBadge: new PlainBadge(2),
      plainDate: plainFormatDate(new Date()),
      plainCart: new PlainCartService(),
      flatBadge: new FlatBadge(4),
      helper: helper(),
    };
  }
}
