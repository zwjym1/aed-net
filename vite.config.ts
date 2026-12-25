import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const tilesOnDisk = existsSync(path.join(root, "public", "tiles", "satellite"));
const tilesOverride = process.env.CAMPUS_TILES;
const campusTilesAvailable =
  tilesOverride === "0" ? false : tilesOverride === "1" ? true : tilesOnDisk;

export default defineConfig({
  // public/ 仅存放离线卫星瓦片；CAMPUS_TILES=0 时整体跳过拷贝，确保产物不含 Esri 瓦片。
  publicDir: campusTilesAvailable ? "public" : false,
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
  define: {
    __CAMPUS_TILES_AVAILABLE__: JSON.stringify(campusTilesAvailable),
  },
});
