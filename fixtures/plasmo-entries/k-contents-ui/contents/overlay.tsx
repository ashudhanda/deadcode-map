import { entryHelper } from '../lib/helper.js';
export const config={matches:['https://example.com/*']};
export const getOverlayAnchor=async()=>{entryHelper(); return document.body;};
export default function Overlay(){return null;}
