import foo from './foo.js';

function bar() {
  const foo = 1;
}

export const keep = bar();
