import { defineConfig } from "astro/config";
export default defineConfig({
  image: { service: { entrypoint: "./src/my-image-service.ts" } },
});
