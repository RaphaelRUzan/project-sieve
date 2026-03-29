import { createReadStream, statSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { homedir } from "node:os";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk";

const HEARTBEAT_STATE = join(homedir(), ".openclaw", "workspace", "memory", "heartbeat-state.json");

const CANVAS_DIR  = join(homedir(), ".openclaw", "canvas");
const ROUTE_PREFIX = "/swipe-deck";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js":   "text/javascript; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png":  "image/png",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
};

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => { data += chunk; });
    req.on("end",  () => resolve(data));
    req.on("error", reject);
  });
}

export default {
  register(api: OpenClawPluginApi) {
    const sessionKey: string =
      (api.pluginConfig?.["notifySession"] as string | undefined) ?? "agent:main:main";

    api.registerHttpRoute({
      path: ROUTE_PREFIX,
      match: "prefix",
      auth: "plugin",

      async handler(req, res) {
        const url = new URL(req.url ?? "/", "http://localhost");
        const subpath = url.pathname.slice(ROUTE_PREFIX.length) || "/";

        // POST /swipe-deck/need-cards — buffer running low, ask agent to generate more
        if (req.method === "POST" && subpath === "/need-cards") {
          let body: unknown;
          try { body = JSON.parse(await readBody(req)); } catch { body = {}; }
          const { remaining = 0, target = 25 } = body as { remaining?: number; target?: number };

          // Write lastRefillRequest to heartbeat-state so heartbeat can debounce
          try {
            const state = existsSync(HEARTBEAT_STATE)
              ? JSON.parse(readFileSync(HEARTBEAT_STATE, "utf8"))
              : {};
            state.lastRefillRequest = new Date().toISOString();
            writeFileSync(HEARTBEAT_STATE, JSON.stringify(state, null, 2));
          } catch (err) {
            api.logger.warn(`[swipe-deck] Could not update heartbeat state: ${err}`);
          }

          const message = `Swipe deck buffer low: ${remaining} cards remaining. Generate ${target - remaining} new cards now and add them to deck-live.`;
          try {
            await api.runtime.subagent.run({ sessionKey, message, deliver: true });
          } catch (err) {
            api.logger.warn(`[swipe-deck] Could not send need-cards to ${sessionKey}: ${err}`);
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        // POST /swipe-deck/submit — receive a single swipe, append to log, notify agent
        if (req.method === "POST" && subpath === "/submit") {
          let body: unknown;
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "invalid JSON" }));
            return;
          }

          // Append to swipe log
          const swipe = body as { deckId?: string; cardId?: string; answer?: string; ts?: number };
          const logPath = join(CANVAS_DIR, "swipe-log.jsonl");
          const line = JSON.stringify({ ...swipe, receivedAt: new Date().toISOString() });
          const { appendFileSync } = await import("node:fs");
          appendFileSync(logPath, line + "\n");

          // Remove swiped card from deck.json immediately
          if (swipe.cardId) {
            const deckPath = join(CANVAS_DIR, "deck.json");
            try {
              const deck = JSON.parse(readFileSync(deckPath, "utf8"));
              deck.cards = (deck.cards ?? []).filter((c: { id: string }) => c.id !== swipe.cardId);
              writeFileSync(deckPath, JSON.stringify(deck, null, 2));
            } catch (err) {
              api.logger.warn(`[swipe-deck] Could not remove card from deck: ${err}`);
            }
          }

          // Notify agent
          const type = (swipe as any).type ? ` [${(swipe as any).type}]` : "";
          const payload = (swipe as any).payload ? ` payload:${JSON.stringify((swipe as any).payload)}` : "";
          const message =
            `Swipe${type}: "${swipe.cardId}" → ${swipe.answer} (deck: ${swipe.deckId ?? "?"})${payload}`;

          try {
            await api.runtime.subagent.run({ sessionKey, message, deliver: true });
          } catch (err) {
            api.logger.warn(`[swipe-deck] Could not notify session ${sessionKey}: ${err}`);
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        // GET — serve static files from canvas dir
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405);
          res.end("Method not allowed");
          return;
        }

        let filePath = subpath === "/" ? "/index.html" : subpath;
        const resolved = normalize(join(CANVAS_DIR, filePath));

        if (!resolved.startsWith(CANVAS_DIR)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }

        let stat;
        try { stat = statSync(resolved); } catch {
          res.writeHead(404);
          res.end("Not found");
          return;
        }

        if (!stat.isFile()) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }

        const mime = MIME[extname(resolved).toLowerCase()] ?? "application/octet-stream";
        res.writeHead(200, {
          "Content-Type":   mime,
          "Content-Length": stat.size,
          "Cache-Control":  "no-cache",
        });
        if (req.method === "HEAD") { res.end(); return; }
        createReadStream(resolved).pipe(res);
      },
    });

    api.logger.info(`[swipe-deck] Ready at ${ROUTE_PREFIX}/ (notify → ${sessionKey})`);
  },
};
