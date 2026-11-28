// A small, forgiving XML parser for OOXML parts: elements, attributes, text, CDATA and entities.
// No namespaces resolution: names keep their prefixes ("a:p"), which is how OOXML is written.

export interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: XNode[];
  /** Text directly inside this element (concatenated). */
  text: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export const decode = (s: string): string =>
  s.indexOf("&") < 0
    ? s
    : s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
        e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e] ?? m),
      );

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

export function parseXml(src: string): XNode {
  const root: XNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XNode[] = [root];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) {
      top.text += decode(src.slice(i));
      break;
    }
    if (lt > i) top.text += decode(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      i = src.indexOf("-->", lt) + 3;
    } else if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt);
      top.text += src.slice(lt + 9, end);
      i = end + 3;
    } else if (src[lt + 1] === "?" || src[lt + 1] === "!") {
      i = src.indexOf(">", lt) + 1;
    } else if (src[lt + 1] === "/") {
      const gt = src.indexOf(">", lt);
      const name = src.slice(lt + 2, gt).trim();
      // Pop to the matching element (tolerates stray end tags).
      for (let k = stack.length - 1; k > 0; k--)
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      i = gt + 1;
    } else {
      // Find the tag's end, skipping ">" inside quoted attribute values.
      let j = lt + 1, q = "";
      for (; j < src.length; j++) {
        const c = src[j];
        if (q) {
          if (c === q) q = "";
        } else if (c === '"' || c === "'") q = c;
        else if (c === ">") break;
      }
      const body = src.slice(lt + 1, j);
      const self = body.endsWith("/");
      const inner = self ? body.slice(0, -1) : body;
      const sp = inner.search(/\s/);
      const name = sp < 0 ? inner : inner.slice(0, sp);
      const node: XNode = { name, attrs: {}, children: [], text: "" };
      if (sp >= 0) for (const m of inner.slice(sp).matchAll(ATTR)) node.attrs[m[1]] = decode(m[3] ?? m[4] ?? "");
      top.children.push(node);
      if (!self) stack.push(node);
      i = j + 1;
    }
  }
  return root.children.find((c) => c.name !== "#text") ?? root;
}

/** First direct child named `name` (or any of the names). */
export const child = (n: XNode | undefined, ...names: string[]): XNode | undefined => n?.children.find((c) => names.includes(c.name));

export const children = (n: XNode | undefined, name: string): XNode[] => n?.children.filter((c) => c.name === name) ?? [];

/** Follow a path of direct children: `path(sp, "p:spPr", "a:xfrm", "a:off")`. */
export const path = (n: XNode | undefined, ...names: string[]): XNode | undefined => names.reduce<XNode | undefined>((a, k) => child(a, k), n);

/** Every descendant named `name`, in document order. */
export function find(n: XNode | undefined, name: string, out: XNode[] = []): XNode[] {
  if (!n) return out;
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    find(c, name, out);
  }
  return out;
}

export const first = (n: XNode | undefined, name: string): XNode | undefined => find(n, name)[0];

/** All text under a node, in order. */
export const textOf = (n: XNode | undefined): string => (n ? n.text + n.children.map(textOf).join("") : "");
