import Badge from 'gjs-addon/components/badge';
import Avatar from 'gjs-addon/components/avatar';
import Typed from 'gjs-addon/components/typed';
import { liveOnlyFromGallery } from 'gjs-addon/components/gallery';
import { formatDate } from 'gjs-addon/utils/format-date';

export default class IndexRoute {
  model() {
    return {
      badge: new Badge(3),
      avatar: Avatar,
      typed: Typed,
      gallery: liveOnlyFromGallery(),
      date: formatDate(new Date()),
    };
  }
}
