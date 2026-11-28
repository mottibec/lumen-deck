import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { lumenDeck } from "@lumen-deck/studio/vite";

export default defineConfig({
  plugins: [lumenDeck(), viteSingleFile()],
  // One copy of three for the engine and the scenes, even when the engine is linked from elsewhere.
  resolve: { dedupe: ["three"] },
  build: { target: "es2022" },
});
