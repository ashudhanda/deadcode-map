import Component from '@glimmer/component';
import { onlyFromGjsLocal } from '../utils/only-from-gjs.js';

export default class HelperUser extends Component {
  get label() {
    return onlyFromGjsLocal();
  }

  async loadDynamic() {
    const mod = await import('../utils/dynamic-target.js');
    return mod.dynamicTarget();
  }

  <template>
    <span>{{this.label}}</span>
  </template>
}
