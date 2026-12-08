import Component from '@glimmer/component';
import { typedHelper } from '../utils/typed-helper.gts';

interface TypedArgs {
  count: number;
}

export default class Typed extends Component<TypedArgs> {
  get label(): string {
    return typedHelper(this.args.count);
  }

  <template>
    <span>{{this.label}}</span>
  </template>
}
