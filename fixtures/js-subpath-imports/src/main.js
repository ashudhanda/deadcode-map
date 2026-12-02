import { usedFn } from '#used';
import { helperFn } from '#utils/helpers';
import { condFn } from '#cond';

console.log('entry point, loads subpath imports:', usedFn(), helperFn(), condFn());
import('#dyn').then((m) => console.log(m.dynFn()));
