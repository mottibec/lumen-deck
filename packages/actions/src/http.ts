// Connect-style middleware serving the registry to the studio:
//   GET  /__studio/api/actions       → { actions: [{ id, title, description, keywords, mutates, input }] }
//   POST /__studio/api/actions/:id   body { input?, dryRun? } → ActionResult | { error } (400)
import type { IncomingMessage, ServerResponse } from "node:http";
import { actions, inputJsonSchema, registry, runAction } from "./actions.ts";
import { ActionError } from "./workspace.ts";

export const ACTIONS_PATH = "/__studio/api/actions";

type Next = (err?: unknown) => void;

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<unknown> {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text.trim() ? JSON.parse(text) : {};
}

/** Mount with `server.middlewares.use(createActionsMiddleware(root))`; matches with or without a mount prefix. */
export function createActionsMiddleware(projectRoot: string) {
  return async (req: IncomingMessage & { originalUrl?: string }, res: ServerResponse, next: Next) => {
    const path = new URL(req.originalUrl ?? req.url ?? "/", "http://x").pathname;
    const m = /\/__studio\/api\/actions(?:\/([\w.-]+))?\/?$/.exec(path);
    if (!m) return next();
    try {
      if (!m[1]) {
        if (req.method !== "GET") return send(res, 405, { error: "GET only" });
        return send(res, 200, { actions: actions.map((a) => ({ id: a.id, title: a.title, description: a.description, keywords: a.keywords, mutates: a.mutates, input: inputJsonSchema(a) })) });
      }
      if (req.method !== "POST") return send(res, 405, { error: "POST only" });
      if (!registry.has(m[1])) return send(res, 404, { error: `unknown action ${m[1]}` });
      const { input, dryRun } = (await body(req)) as { input?: unknown; dryRun?: boolean };
      send(res, 200, await runAction(m[1], input, { projectRoot, dryRun }));
    } catch (e) {
      send(res, e instanceof ActionError || e instanceof SyntaxError ? 400 : 500, { error: e instanceof Error ? e.message : String(e) });
    }
  };
}
