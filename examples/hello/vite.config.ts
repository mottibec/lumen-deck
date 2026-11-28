import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { lumenDeck } from "@lumen-deck/studio/vite";

export default defineConfig({
  plugins: [viteSingleFile(), lumenDeck()],
  server: { port: 5300, strictPort: true },
  preview: { port: 5300, strictPort: true },
  build: { target: "es2022" },
});
