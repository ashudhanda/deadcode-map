// SvelteKit universal page load: the framework calls it, nothing imports this file.
// Batch 60: it imports the live helper, so liveHelper stays live.
import { liveHelper } from './live-helper.js';
export function load() { return { title: 'home', x: liveHelper() }; }
