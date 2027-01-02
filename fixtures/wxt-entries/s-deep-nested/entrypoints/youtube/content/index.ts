import { entryHelper } from '../../../src/helper.js';
export default defineContentScript({matches:['*://*/*'],main(){entryHelper();}});
