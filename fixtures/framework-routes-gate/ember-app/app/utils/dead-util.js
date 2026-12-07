// Ember util: utils are imported by app code, NOT resolver-loaded,
// so this file is ordinary code. Batch 63 control: it must surface
// as SAFE even though it sits under app/ in an Ember app.
export function deadUtilFn() { return 6; }
