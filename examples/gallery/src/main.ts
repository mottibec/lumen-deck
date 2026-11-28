import { mount } from "@lumen-deck/engine";
import deck from "./deck";
import catalogDeck from "./catalog-deck";

mount(new URLSearchParams(location.search).has("catalog") ? catalogDeck : deck);
