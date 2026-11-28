// Just enough Markdown for Claude's answers: paragraphs, headings, lists, fenced code, `code`,
// **bold** and *emphasis*. Built as DOM nodes, so nothing in the text is ever parsed as HTML.
import { h } from "./dom";

function inline(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g;
  let last = 0;
  for (let m; (m = re.exec(text)); last = re.lastIndex) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1] !== undefined ? h("code", null, m[1]) : m[2] !== undefined ? h("b", null, m[2]) : h("em", null, m[3]));
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function markdown(src: string): HTMLElement {
  const root = h("div", { class: "md" });
  const lines = src.replace(/\r/g, "").split("\n");
  let para: string[] = [];
  let list: HTMLElement | null = null;
  const flush = () => {
    if (para.length) root.append(h("p", null, ...inline(para.join(" "))));
    para = [];
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      root.append(h("pre", null, h("code", null, code.join("\n"))));
      continue;
    }
    const head = /^(#{1,4})\s+(.*)$/.exec(line);
    const item = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);
    if (head) {
      flush();
      root.append(h("h4", null, ...inline(head[2])));
    } else if (item) {
      if (para.length) flush();
      if (!list) root.append((list = h(/^\s*\d/.test(line) ? "ol" : "ul")));
      list.append(h("li", null, ...inline(item[1])));
    } else if (!line.trim()) flush();
    else {
      list = null;
      para.push(line.trim());
    }
  }
  flush();
  return root;
}
