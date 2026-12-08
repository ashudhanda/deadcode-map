import Component from '@glimmer/component';
import { formatDate } from '../utils/format-date.gts';
import Avatar from './avatar.gjs';
import { liveOnlyFromGjs } from '../utils/live-only-from-gjs.js';

export default class Badge extends Component {
  get label() {
    return `${liveOnlyFromGjs(this.args.count)} — ${formatDate(this.args.date)}`;
  }

  <template>
    <span class="badge">
      <Avatar @initial={{@initial}} />
      {{this.label}}
    </span>
  </template>
}

export function liveBadgeHelper(count) {
  return count > 0;
}
