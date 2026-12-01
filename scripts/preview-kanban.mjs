// Run only after the project has a verified frontend build. No Vite, dotenv,
// production routing, proxy, analytics collector, Mongo client or disk writes.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { getRequestListener } from "@hono/node-server";
import { registerKanbanRoutes } from "../server/kanban.js";
import { createKanbanMemory } from "../tests/helpers/kanban-memory.mjs";

const PORT = 4173;
const HOSTS = new Set(["localhost:4173", "127.0.0.1:4173"]);
const MIME = new Map(Object.entries({
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".avif": "image/avif", ".gif": "image/gif", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
}));
const allowedName = (s) => typeof s === "string" && s.length <= 500 &&
  s.split("/").every((part) => part && !part.startsWith(".") && !/[\\:\x00-\x1f\x7f%?#]/.test(part));
const samePath = (a, b) => path.relative(a, b) === "";
async function loadAssets() {
  const project = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  const linked = path.join(project, "dist", "client"), root = await realpath(linked);
  const managed = "D:/ProgramFiles/program/gulong-agent-build/current/dist/client";
  if (!samePath(root, linked) && !(process.platform === "win32" && samePath(root, path.resolve(managed)) &&
      samePath(root, await realpath(managed)))) throw Error("预览拒绝未经核验的构建目录");
  async function checkedRead(name, max) {
    const filename = path.join(root, ...name.split("/"));
    if (!samePath(filename, await realpath(filename))) throw Error("预览拒绝重定向文件");
    const info = await stat(filename);
    if (!info.isFile() || info.size > max) throw Error("预览文件未通过类型或大小检查");
    const bytes = await readFile(filename);
    if (bytes.byteLength !== info.size) throw Error("预览文件在读取期间发生变化");
    return bytes;
  }
  const raw = await checkedRead("deployment-manifest.json", 2 * 1024 * 1024);
  const manifest = JSON.parse(raw);
  if (manifest.version !== 1 || !manifest.files || !Object.hasOwn(manifest.files, "index.html") || Object.keys(manifest.files).length > 10000) {
    throw Error("缺少有效的客户端构建清单");
  }
  const entries = new Map([["deployment-manifest.json", () => raw]]);
  for (const [name, info] of Object.entries(manifest.files)) {
    if (!allowedName(name) || name === "deployment-manifest.json") throw Error("构建清单包含不安全的文件名");
    if (!MIME.has(path.extname(name).toLowerCase())) continue;
    if (!Number.isSafeInteger(info?.bytes) || info.bytes < 0 ||
        info.bytes > 64 * 1024 * 1024 || !/^[\da-f]{64}$/.test(info.sha256)) throw Error("构建清单不完整");
    entries.set(name, async () => {
      const bytes = await checkedRead(name, info.bytes);
      if (bytes.length !== info.bytes || createHash("sha256").update(bytes).digest("hex") !== info.sha256) throw Error("构建文件与清单不一致");
      return bytes;
    });
  }
  await entries.get("index.html")();
  return entries;
}

async function start() {
  const assets = await loadAssets();
  const app = new Hono();
  const { deps } = createKanbanMemory(); // Real clock. All adapters injected; no production fallback loads.
  app.use("*", async (c, next) => {
    c.header("Referrer-Policy", "no-referrer"); c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff"); c.header("X-DNS-Prefetch-Control", "off");
    c.header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    await next();
  });
  registerKanbanRoutes(app, deps);
  app.all("*", async (c) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(c.req.url).pathname); } catch { return c.text("无效路径", 400); }
    if (/^\/api(?:\/|$)/i.test(pathname)) return c.json({ code: "QA_ROUTE_NOT_AVAILABLE" }, 404);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.text("不支持此方法", 405);
    const key = pathname.slice(1).replace(/\/$/, "");
    if (key && !allowedName(key)) return c.text("无效路径", 400);
    const name = assets.has(key) ? key : !path.posix.extname(key) ? "index.html" : "";
    const load = assets.get(name);
    if (!load) return c.text("没有此文件", 404);
    try {
      const bytes = await load();
      return new Response(c.req.method === "HEAD" ? null : bytes, {
        headers: { "Content-Type": MIME.get(path.extname(name).toLowerCase()), "Content-Length": String(bytes.length) },
      });
    } catch { return c.text("客户端构建与清单不一致，预览已拒绝此文件", 503); }
  });
  const listener = getRequestListener(app.fetch);
  const server = createServer((req, res) => {
    if (req.socket.remoteAddress !== "127.0.0.1" || !HOSTS.has(req.headers.host) ||
        !req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
      res.writeHead(403, { "Cache-Control": "no-store" }); res.end("Loopback preview only"); return;
    }
    return listener(req, res);
  });
  server.on("error", () => { console.error("本机预览端口不可用；未更换端口，也未停止其他服务。"); process.exitCode = 1; });
  server.listen(PORT, "127.0.0.1", () => console.log("本机临时看板：http://127.0.0.1:4173/kanban （不连接官网，退出后清空）"));
}
start().catch(() => { console.error("本机看板预览无法启动，请确认此项目的 dist/client 已通过构建清单核验。"); process.exitCode = 1; });
