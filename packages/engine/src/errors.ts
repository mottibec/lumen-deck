export interface ShaderErrorInfo {
  /** Pass name (`gfx.pass(..., { name })`) or material name, else "shader". */
  file: string;
  /** Line in the caller's own source when known (passes reset numbering with `#line 1`). */
  line?: number;
  stage: "vertex" | "fragment" | "link";
  message: string;
  /** A few source lines around the error, the failing one marked. */
  excerpt: string;
}

export function parseShaderError(gl: WebGLRenderingContext, program: WebGLProgram, vs: WebGLShader, fs: WebGLShader): ShaderErrorInfo {
  const failed = !gl.getShaderParameter(fs, gl.COMPILE_STATUS) ? fs : !gl.getShaderParameter(vs, gl.COMPILE_STATUS) ? vs : null;
  const stage = failed === fs ? "fragment" : failed === vs ? "vertex" : "link";
  const log = ((failed ? gl.getShaderInfoLog(failed) : gl.getProgramInfoLog(program)) ?? "").trim();
  const source = (failed && gl.getShaderSource(failed)) || gl.getShaderSource(fs) || "";
  const file = /\/\/ deck:file (.+)/.exec(source)?.[1].trim() ?? /#define SHADER_NAME (.+)/.exec(source)?.[1].trim() ?? "shader";
  const m = /ERROR:\s*\d+:(\d+):\s*(.*)/.exec(log);
  const line = m ? Number(m[1]) : undefined;
  const lines = source.split("\n");
  // With `#line 1`, reported line N is N lines after the directive.
  const directive = lines.findIndex((l) => l.trim() === "#line 1");
  const excerpt = line === undefined ? "" : lines
    .map((text, i) => ({ text, n: directive >= 0 ? i - directive : i + 1 }))
    .filter(({ n }) => Math.abs(n - line) <= 2 && n > 0)
    .map(({ text, n }) => `${n === line ? ">" : " "} ${String(n).padStart(4)} | ${text}`)
    .join("\n");
  return { file, line, stage, message: m ? m[2] : log.split("\n")[0] || "shader failed to link", excerpt };
}
