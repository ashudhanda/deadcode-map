// Public API root: re-exports every live module. The test-app imports
// this package by its bare name only (`import { Badge } from 'my-addon2-v2'`).
export { default as Badge } from './components/badge.js';
export { formatDate } from './utils/format-date.js';
export { default as CartService } from './services/cart.js';
