import { entryHelper } from './lib/helper.js';
export const config={matches:['https://example.com/*']};
export const getStyle=()=>{entryHelper(); return null;};
export default function Overlay(){return null;}
