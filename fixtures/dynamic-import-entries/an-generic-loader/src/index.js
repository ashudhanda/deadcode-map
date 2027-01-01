function register(fn) { return fn; }
const C = register(() => import('../local/plugin.js'));
console.log(C);
