// Putting the adapter into a page: a classic (blocking) script tag as the first script of the
// document, so the virtual clock is in place before any of the page's own code runs.

export const ADAPTER_PATH = "/__lumen-deck/adapter.js";

export function adapterTag(options: object = {}, path = ADAPTER_PATH): string {
  const o = Object.keys(options).length ? `?o=${encodeURIComponent(JSON.stringify(options))}` : "";
  return `<script src="${path}${o}"></script>`;
}

/**
 * Insert `tag` right after `<head>`'s opening tag, keeping a leading `<meta charset>` first, or
 * before the first script if one comes earlier (a page without a head). Falls back to after
 * `<html>` / the doctype, then to the very start.
 */
export function injectHtml(html: string, tag: string): string {
  const firstScript = html.search(/<script\b/i);
  const head = /<head\b[^>]*>/i.exec(html);
  let at: number;
  if (head && (firstScript < 0 || head.index < firstScript)) {
    at = head.index + head[0].length;
    const charset = /^\s*<meta\s[^>]*charset[^>]*>/i.exec(html.slice(at));
    if (charset) at += charset[0].length;
  } else if (firstScript >= 0) at = firstScript;
  else {
    const m = /<html\b[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
    at = m ? m.index + m[0].length : 0;
  }
  return html.slice(0, at) + tag + html.slice(at);
}

/** Whether a response is a page to inject into. */
export const isHtml = (contentType: string | undefined) => !!contentType && /^text\/html\b/i.test(contentType);
