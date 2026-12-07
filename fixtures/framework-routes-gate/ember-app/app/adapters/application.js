// Ember adapter: the resolver instantiates it by lookup name
// (adapter:application), nothing imports this file. Batch 63.
import JSONAPIAdapter from '@ember-data/adapter/json-api';
export default class ApplicationAdapter extends JSONAPIAdapter {}
