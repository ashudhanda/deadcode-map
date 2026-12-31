import { storyHelper } from './helper.js';
function deadLocal() { return 3; }
export default { title: 'W' };
export const Primary = () => { const unusedLocal = 4; return storyHelper(); };
