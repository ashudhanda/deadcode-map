// Dead except for the relative-path mention '../kept-by-relative.js'
// in the live sub/loader.js. The exported symbol is deliberately NOT
// named after the file, so only the path attribution keeps it at
// REVIEW.
export function keptByRelativeFn() { return 1; }
