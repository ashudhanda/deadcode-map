import { C } from './c';
class D extends C { get() { return 1; } }
console.log(new D().get());
