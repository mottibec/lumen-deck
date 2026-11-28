import type { Brand } from "@lumen-deck/engine";

// An invented brand for the gallery: a four-point north star with a round eye.
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 120">
<path fill-rule="evenodd" fill="#fff" d="M50 0 C54 38 60 52 100 60 C60 68 54 82 50 120 C46 82 40 68 0 60 C40 52 46 38 50 0 Z M50 49 A11 11 0 1 0 50.01 49 Z"/>
</svg>`;

export const brand: Brand = {
  name: "Northwind",
  colors: { accent: "#5b8cff", accent2: "#ffb25e", ink: "#f3f5fa", paper: "#04060c" },
  logoSvg: LOGO,
};
