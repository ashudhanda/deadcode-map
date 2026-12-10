import { defineConfig } from "astro/config";
export default defineConfig({
  image: {
    service: {
      entrypoint: "./src/image-service.ts",
      build: { entrypoint: "./src/build-service.ts" },
      runtime: { entrypoint: "./src/runtime-service.ts" },
    },
  },
});
