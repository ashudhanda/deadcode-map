import Component from '@glimmer/component';

export default class DeadWidget extends Component {
  <template>
    <span class="dead-widget">never rendered</span>
  </template>
}

export function deadWidgetHelper() {
  return 'dead';
}
