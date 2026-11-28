import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { encodeOutput } from "../src/overlay";

const shader = () => ({ fragmentShader: "void main() {\n#include <colorspace_fragment>\n}", vertexShader: "", uniforms: {} }) as unknown as THREE.WebGLProgramParametersWithUniforms;

describe("overlay colour", () => {
  it("encodes built-in materials' linear output to sRGB after three's colour-space step", () => {
    const mat = new THREE.MeshStandardMaterial();
    encodeOutput(mat);
    const s = shader();
    mat.onBeforeCompile(s, null as unknown as THREE.WebGLRenderer);
    expect(s.fragmentShader).toContain("#include <colorspace_fragment>\ngl_FragColor = sRGBTransferOETF(gl_FragColor);");
    expect(mat.customProgramCacheKey()).toContain("deck-overlay-srgb");
  });

  it("keeps an existing onBeforeCompile hook", () => {
    const mat = new THREE.MeshBasicMaterial();
    let called = 0;
    mat.onBeforeCompile = () => void called++;
    encodeOutput(mat);
    mat.onBeforeCompile(shader(), null as unknown as THREE.WebGLRenderer);
    expect(called).toBe(1);
  });
});
