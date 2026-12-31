function deadLocal() { return helper() + exportedHelper(); }
function helper() { return 2; }
export function exportedHelper() { return 3; }
export function main() { return 1; }
console.log(main());
