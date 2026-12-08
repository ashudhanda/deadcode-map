// Barrel with a template: the re-export below is salvaged by parse-gjs.js,
// so gallery-only.js is live through this file even though nothing imports
// this component file directly except the test-app route.
export { liveOnlyFromGallery } from '../utils/gallery-only.js';

export const Gallery = <template>
  <span>gallery</span>
</template>;
