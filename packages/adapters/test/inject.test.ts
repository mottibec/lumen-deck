import { describe, expect, it } from "vitest";
import { adapterTag, injectHtml } from "../src/node/inject";

const TAG = "<script src=/a.js></script>";

describe("injectHtml", () => {
  it("goes first in <head>, after a leading meta charset", () => {
    expect(injectHtml(`<!doctype html><html><head><meta charset="utf-8"><title>x</title><script src="app.js"></script></head></html>`, TAG)).toBe(
      `<!doctype html><html><head><meta charset="utf-8">${TAG}<title>x</title><script src="app.js"></script></head></html>`,
    );
  });

  it("keeps head attributes and handles no charset", () => {
    expect(injectHtml(`<HEAD lang="en"><script type="module" src="/m.js"></script>`, TAG)).toBe(`<HEAD lang="en">${TAG}<script type="module" src="/m.js"></script>`);
  });

  it("precedes a script that comes before any head", () => {
    expect(injectHtml(`<html><script>early()</script><head></head>`, TAG)).toBe(`<html>${TAG}<script>early()</script><head></head>`);
  });

  it("falls back to after <html>, the doctype, or the start", () => {
    expect(injectHtml(`<!DOCTYPE html><html class="x"><body>hi</body>`, TAG)).toBe(`<!DOCTYPE html><html class="x">${TAG}<body>hi</body>`);
    expect(injectHtml(`<!doctype html><p>hi`, TAG)).toBe(`<!doctype html>${TAG}<p>hi`);
    expect(injectHtml(`<p>hi</p>`, TAG)).toBe(`${TAG}<p>hi</p>`);
  });

  it("puts options on the script URL", () => {
    expect(adapterTag()).toBe(`<script src="/__lumen-deck/adapter.js"></script>`);
    const tag = adapterTag({ adapter: "reveal", chapters: [0, 12.5] });
    const src = /src="([^"]+)"/.exec(tag)![1];
    expect(JSON.parse(new URL(src, "http://x").searchParams.get("o")!)).toEqual({ adapter: "reveal", chapters: [0, 12.5] });
  });
});
