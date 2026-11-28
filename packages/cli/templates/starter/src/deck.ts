import { defineDeck } from "@lumen-deck/engine";
import title from "./scenes/title";
import hero from "./scenes/hero";

export default defineDeck({
  title: "{{title}}",
  scenes: [title, hero],
  background: "#04050a",
  brand: { name: "{{title}}", colors: { accent: "#7aa2ff", accent2: "#ffb36b", ink: "#eef1f6", paper: "#04050a" } },
});
