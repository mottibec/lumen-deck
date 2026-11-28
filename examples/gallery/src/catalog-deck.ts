// `?catalog`: one scene per catalog entry, for the library's preview stills
// (packages/scenes/scripts/catalog.mjs). Scenes use their catalog example options.
import { defineDeck, type Scene } from "@lumen-deck/engine";
import { catalog, create, kineticTitle, postPresets, transitions, type PostPreset } from "@lumen-deck/scenes";
import { brand } from "./brand";

const scenes: Scene[] = [];
for (const m of catalog) {
  if (m.kind === "scene") scenes.push(create(m.id, { id: m.id }) as Scene);
  if (m.kind === "transition") {
    if (m.id === "cloudDive") {
      scenes.push(create("stormToLogo", { id: `from-${m.id}` }) as Scene, create("phoneReveal", { id: `to-${m.id}`, enterWith: m.id }) as Scene);
    } else {
      scenes.push(
        kineticTitle({ id: `from-${m.id}`, headline: "Before.", background: "ink" }),
        kineticTitle({ id: `to-${m.id}`, headline: "After.", background: "grid", enterWith: m.id }),
      );
    }
  }
  if (m.kind === "post") {
    const name = m.id.slice(5) as PostPreset;
    scenes.push(kineticTitle({ id: m.id, headline: m.title, subline: m.description, background: "grid", post: postPresets[name] }));
  }
}

export default defineDeck({ title: "Northwind · catalog", brand, background: "#04060c", transitions, scenes, start: "auto" });
