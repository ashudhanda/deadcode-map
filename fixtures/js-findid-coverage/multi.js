// Two arrow functions share one declarator line. The first has a
// one-line body (no body lines, so coverage cannot demote it); the
// second has a multi-line body whose lines are covered by tests (see
// lcov.info), so it demotes to REVIEW. Same base id, different
// grades — both findings must survive (batch 27: the first version
// of the id fix only disambiguated same-grade collisions and dropped
// the SAFE sibling).
const a = () => { return 1; }, a = () => {
  return 2;
};
console.log('live');
