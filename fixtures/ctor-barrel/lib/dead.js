// Planted dead class: re-exported by the barrel but never constructed.
// Its constructor must stay REVIEW (the fix must not hide it).
export default class Dead {
  constructor() {
    this.dead = true;
  }
}
