import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { formatSource, parseStack } from "../src/source";
import { overlayItems } from "../src/pick";

const ENGINE = "/@fs/Users/me/lumen-deck/packages/engine/src/";
const skipEngine = (f: string) => f.startsWith(ENGINE);

describe("parseStack", () => {
  it("skips engine frames and drops the origin and HMR query (Chrome)", () => {
    const stack = `Error
    at callerSource (http://localhost:5300${ENGINE}source.ts:31:52)
    at new TextBlockImpl (http://localhost:5300${ENGINE}text.ts?v=3f2a:160:21)
    at Object.text (http://localhost:5300${ENGINE}deck.ts:290:72)
    at Object.create (http://localhost:5300/src/scenes/intro.ts?t=1764330000000:57:20)
    at Deck.makeRunner (http://localhost:5300${ENGINE}deck.ts:381:28)`;
    expect(parseStack(stack, skipEngine)).toEqual({ file: "/src/scenes/intro.ts", line: 57, col: 20 });
  });

  it("reads Firefox / Safari frames and anonymous Chrome frames", () => {
    expect(parseStack("create@http://localhost:5300/src/a.ts:12:4\n")).toEqual({ file: "/src/a.ts", line: 12, col: 4 });
    expect(parseStack("    at http://127.0.0.1:5301/src/b%20c.ts:3:9")).toEqual({ file: "/src/b c.ts", line: 3, col: 9 });
  });

  it("keeps /@fs paths of files outside the root and skips node_modules", () => {
    const stack = `    at x (http://localhost:5300/node_modules/.vite/deps/three.js:10:1)
    at y (http://localhost:5300/@fs/Users/me/shared/scene.ts:8:2)`;
    expect(parseStack(stack)).toEqual({ file: "/@fs/Users/me/shared/scene.ts", line: 8, col: 2 });
  });

  it("returns undefined without a usable frame", () => {
    expect(parseStack(undefined)).toBeUndefined();
    expect(parseStack("Error\n    at <anonymous>")).toBeUndefined();
  });

  it("formats project-relative", () => {
    expect(formatSource({ file: "/src/scenes/intro.ts", line: 42, col: 1 })).toBe("src/scenes/intro.ts:42");
  });
});

describe("overlayItems", () => {
  it("returns visible meshes with design-space boxes, topmost first", () => {
    const root = new THREE.Scene();
    const card = new THREE.Mesh(new THREE.PlaneGeometry(100, 50), new THREE.MeshBasicMaterial());
    card.name = "card";
    card.position.set(200, 100, 0);
    card.userData.deckOrder = 1;
    const top = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial());
    top.renderOrder = 2;
    const hidden = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial({ opacity: 0 }));
    const group = new THREE.Group();
    group.scale.setScalar(2);
    group.userData.deckSource = { file: "/src/s.ts", line: 9, col: 1 };
    group.add(top);
    root.add(card, group, hidden);
    const items = overlayItems(root, "s");
    expect(items.map((i) => i.label)).toEqual(["Plane", "card"]);
    expect(items[0].box).toEqual({ x: -10, y: -10, w: 20, h: 20 });
    expect(items[0].source).toEqual({ file: "/src/s.ts", line: 9, col: 1 });
    expect(items[1].box).toEqual({ x: 150, y: 75, w: 100, h: 50 });
  });
});
