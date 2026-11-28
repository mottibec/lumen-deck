import * as THREE from "three";
import { ease, lerp, type Scene } from "@lumen-deck/engine";
import { glassCard } from "../card";

export default {
  id: "orbit",
  title: "Real 3D",
  enterWith: "push",
  beats: [{ dur: 3 }, { dur: 2.4 }, { dur: 3, hold: 3 }],
  notes: [
    "A lit three.js scene: metal knot, emissive rings and orbiting lights. Only emissive parts bloom.",
    "The camera pushes in on one eased curve; a glass card slides in over the 3D frame.",
    "Rise to a high orbit. Everything here is a pure function of the beat and the seconds into it.",
  ],
  create(ctx) {
    const { gfx, view } = ctx;
    const accent = ctx.brand.colors?.accent ?? "#7aa2ff";
    const warm = ctx.brand.colors?.accent2 ?? "#ff8a5c";
    const hdr = gfx.target({ depth: true, samples: 4 });

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x020308);
    scene.fog = new THREE.Fog(0x020308, 14, 34);
    const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 100);

    const knot = new THREE.Mesh(
      new THREE.TorusKnotGeometry(1.25, 0.38, 220, 32),
      new THREE.MeshStandardMaterial({ color: 0xb8c4e0, metalness: 0.85, roughness: 0.22 }),
    );
    knot.name = "Torus knot";
    knot.position.y = 1.6;
    scene.add(knot);
    const ringMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(accent), emissiveIntensity: 5 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.025, 12, 200), ringMat);
    ring.name = "Emissive ring";
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 1.6;
    scene.add(ring);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(12, 96), new THREE.MeshStandardMaterial({ color: 0x0b0e16, metalness: 0.4, roughness: 0.55 }));
    floor.name = "Floor";
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const orbs: THREE.Mesh[] = [];
    const orbLights: THREE.PointLight[] = [];
    for (let i = 0; i < 3; i++) {
      const col = new THREE.Color(i === 1 ? warm : accent);
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 24, 16), new THREE.MeshStandardMaterial({ color: 0, emissive: col, emissiveIntensity: 9 }));
      const light = new THREE.PointLight(col, 10, 9, 1.6);
      orb.name = `Orb ${i + 1}`;
      orb.add(light);
      scene.add(orb);
      orbs.push(orb);
      orbLights.push(light);
    }
    // Engine text placed in the 3D world, lying on the floor in front of the knot.
    const label = ctx.text("LINEAR HDR · AgX · BLOOM", { font: "mono", weight: 700, size: 72, align: "center", valign: "middle", tracking: 0.12, color: "#9fb6ff" });
    const label3D = label.in3D(0.0045);
    label3D.rotation.x = -Math.PI / 2;
    label3D.position.set(0, 0.01, 3.4);
    scene.add(label3D);
    scene.add(new THREE.HemisphereLight(0x8aa0ff, 0x0a0a12, 0.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(4, 8, 3);
    scene.add(sun);

    const overlay = ctx.overlay();
    const card = glassCard(720, 300, accent);
    const title = ctx.text("Real 3D, real light", { font: "display", weight: 800, size: 54 });
    const body = ctx.text("three.js scenes render to linear HDR, then bloom, AgX tone mapping and grading. Text stays crisp on top.", {
      font: "text", size: 28, color: "#c4cbe0", maxWidth: 600, leading: 1.4,
    });
    const panel = new THREE.Group();
    panel.add(card.mesh, title.mesh, body.mesh);
    overlay.add(panel);
    card.mesh.renderOrder = 0;
    title.mesh.renderOrder = body.mesh.renderOrder = 1;
    const lineReveal = { style: "fade" as const, by: "line" as const, stagger: 0.5 };
    const target = new THREE.Vector3(0, 1.4, 0);
    // Studio select mode: raycast the 3D objects under a design-space point.
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const pickable = [knot, ring, ...orbs, floor];
    const bbox = new THREE.Box3();
    let last = -1;

    return {
      enter() {
        last = -1;
      },
      update(f) {
        if (f.beat !== last) {
          if (f.dir > 0 && f.live && f.beat > 0) ctx.sfx(f.beat === 1 ? "swoosh" : "riser", { gain: 0.5 });
          last = f.beat;
        }
        const t = f.t;
        const push = f.k(1, 0, 2.4);
        const rise = f.k(2, 0, 3, ease.inOutQuart);
        const angle = 0.7 + t * 0.12 + f.k(0, 0, 3) * 0.6;
        const radius = lerp(lerp(11.5, 8.6, push), 13, rise);
        const height = lerp(lerp(2.6, 2.1, push), 8.5, rise);
        camera.position.set(Math.cos(angle) * radius, height, Math.sin(angle) * radius);
        target.y = lerp(1.4, 0.8, rise);
        camera.lookAt(target);
        camera.aspect = gfx.aspect;
        // Keep the landscape framing's width on portrait screens (capped).
        camera.fov = Math.min(75, (2 * Math.atan((Math.tan((19 * Math.PI) / 180) * 16) / 9 / Math.min(camera.aspect, 16 / 9)) * 180) / Math.PI);
        camera.updateProjectionMatrix();

        knot.rotation.set(t * 0.21, t * 0.33, 0);
        ringMat.emissiveIntensity = 1 + 5 * f.k(0, 0.4, 2) * f.enter;
        for (let i = 0; i < 3; i++) {
          const a = t * (0.6 + i * 0.17) + (i * Math.PI * 2) / 3;
          orbs[i].position.set(Math.cos(a) * 2.6, 1.6 + Math.sin(a * 2) * 0.35, Math.sin(a) * 2.6);
          orbLights[i].intensity = 10 * f.enter;
        }

        const portrait = view.aspect < 1;
        const s = portrait ? 2.2 : 1;
        const slide = f.k(1, 0.2, 1.4, ease.outCubic) * (1 - rise);
        panel.scale.setScalar(s);
        panel.position.set(portrait ? 960 : view.x0 + 140 + 360, view.y1 - (120 + 150) * s, 0);
        card.mesh.position.x = -(1 - slide) * 80;
        card.u.uAlpha.value = slide;
        title.x = body.x = -300;
        title.y = -110;
        body.y = -30;
        title.alpha = body.alpha = slide;
        label.alpha = f.k(0, 0.8, 2.4);
        title.show(f.k(1, 0.4, 1.4));
        body.show(f.k(1, 0.6, 2.2, ease.linear), lineReveal);
      },
      pick(x, y) {
        ray.setFromCamera(ndc.set(...view.toClip(x, y)), camera);
        return ray.intersectObjects(pickable, false).map((hit) => {
          bbox.setFromObject(hit.object);
          const { min: a, max: b } = bbox;
          const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? b.x : a.x, i & 2 ? b.y : a.y, i & 4 ? b.z : a.z));
          return { label: hit.object.name, box: { ...ctx.rectOf(corners, camera) }, data: { distance: +hit.distance.toFixed(2) } };
        });
      },
      render(out) {
        gfx.draw(scene, camera, hdr, { color: 0x020308 });
        gfx.post(hdr, out, { bloom: 0.8, threshold: 1, radius: 0.55, exposure: 1.1, vignette: 0.3, grain: 0.02 });
        overlay.render(out);
      },
      dispose() {
        gfx.free(hdr);
        for (const t of [title, body, label]) t.dispose();
      },
    };
  },
} satisfies Scene;
