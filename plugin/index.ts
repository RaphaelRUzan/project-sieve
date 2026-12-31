import { createReadStream, statSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { homedir } from "node:os";
import { createSwipeService } from "./swipe-receipts.mjs";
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
    req.on("data", (chunk) => { if (data.length + chunk.length > 65536) { reject(new Error("Request body too large")); req.destroy(); return; } data += chunk; });
    req.on("end",  () => resolve(data));
    req.on("error", reject);
  });
}

export default {
  register(api: OpenClawPluginApi) {
    const sessionKey: string =
      (api.pluginConfig?.["notifySession"] as string | undefined) ?? "agent:main:main";

    const swipes = createSwipeService({ canvasDir: CANVAS_DIR, receiptDir: join(homedir(), ".openclaw", "workspace", "memory", "swipe-receipts"), notify: message => api.runtime.subagent.run({ sessionKey, message, deliver: true }), logger: api.logger });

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
          try { body = JSON.parse(await readBody(req)); } catch { body = null; }
          const input = body as { remaining?: number; target?: number } | null;
          if (!input || !Number.isInteger(input.remaining) || !Number.isInteger(input.target) || input.remaining! < 0 || input.target! < input.remaining! || input.target! > 100) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Invalid refill request" })); return;
          }
          const { remaining, target } = input as { remaining: number; target: number };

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

        // POST /submit: decisions resolve against the canonical deck, never client payloads.
        if (req.method === "POST" && subpath === "/submit") {
          try {
            const body = JSON.parse(await readBody(req));
            const result = await swipes.submit(body);
            res.writeHead(result.status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(result.body));
          } catch (err) {
            api.logger.warn(`[swipe-deck] submit rejected: ${err}`);
            res.writeHead(err instanceof SyntaxError ? 400 : 503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Could not process swipe; review receipt before retrying" }));
          }
          return;
        }

        // Serve a fresh canonical revision with every displayed card; consumed revisions never reappear.
        if (req.method === "GET" && subpath === "/deck.json") {
          try {
            const deck = swipes.visibleDeck();
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify(deck));
          } catch (err) {
            res.writeHead(503); res.end("Deck unavailable");
          }
          return;
        }

        // Read a receipt's current state (not the private approval payload).
        if (req.method === "GET" && /^\/receipts\/[a-f0-9]{64}$/.test(subpath)) {
          try {
            const receipt = swipes.readReceipt(subpath.split("/").at(-1)!);
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            res.end(JSON.stringify(receipt));
          } catch { res.writeHead(404); res.end("Receipt unavailable"); }
          return;
        }

        // GET — serve static files from canvas dir
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405);
          res.end("Method not allowed");
          return;
        }

        if (!["/", "/index.html"].includes(subpath)) { res.writeHead(404); res.end("Not found"); return; }
        const filePath = "/index.html";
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
