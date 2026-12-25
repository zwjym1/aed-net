import { defineConfig } from "vite";

export default defineConfig({
  // 产物不包含离线瓦片资源。
  publicDir: false,
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: process.env.npm_lifecycle_event === 'build:single' ? false : {
          groups: [
            { name: "campus-data", test: /\/data\/.*\.(geojson|json)/ },
            { name: "three-core", test: /three\.core\.js$/ },
            { name: "three-render", test: /three\.module\.js$/ },
          ],
        },
      },
    },
  },
});
