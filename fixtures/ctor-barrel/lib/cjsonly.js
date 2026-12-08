// CJS-isolation: this class is constructed ONLY via a CJS require
// through a barrel — no ESM consumer touches it.
export default class CjsOnly {
  constructor() {
    this.cjs = true;
  }
}
