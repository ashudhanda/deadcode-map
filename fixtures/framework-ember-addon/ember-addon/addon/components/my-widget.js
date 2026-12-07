import { liveUtil } from '../utils/live-util.js';
export default class MyWidget {
  constructor() { this.label = liveUtil('widget'); }
  render() { return this.label; }
}
export function widgetHelper() { return 'widget'; }
