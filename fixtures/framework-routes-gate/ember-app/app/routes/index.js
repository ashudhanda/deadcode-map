// Ember route: the resolver instantiates the default-exported class
// by name (route:index), nothing imports this file.
import Route from '@ember/routing/route';
export default class IndexRoute extends Route {
  model() { return { title: 'home' }; }
}
