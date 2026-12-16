import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";

const nextExport = process.argv.includes("--next-export");
const root = await realpath(process.cwd());
const files = await readdir(root, { withFileTypes: true });
const pages = files
  .filter((file) => file.isFile() && !file.name.startsWith(".") && /\.html?$/i.test(file.name))
  .map((file) => file.name);
const entry = pages.includes("index.html") ? "index.html" : pages.length === 1 ? pages[0] : "";
const mirrors = entry === "index.html" ? [] : (
  await Promise.all(files.filter((file) => file.isDirectory() && !file.name.startsWith(".")).map(async (dir) => {
    const path = resolve(root, dir.name, entry);
    return (await stat(path).catch(() => null))?.isFile() ? resolve(root, dir.name) : null;
  }))
).filter(Boolean);
const pageRoot = mirrors.length === 1 ? mirrors[0] : root;
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

if (nextExport) contentTypes[".txt"] = "text/plain; charset=utf-8";

if (process.argv.includes("--check")) {
  console.log(entry);
} else {
  if (!entry) throw new Error("Missing unambiguous root HTML entry");
  createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }

    try {
      const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      const parts = path.split("/").filter(Boolean);
      if (parts.some((part) => part.startsWith("."))) throw new Error("Hidden path");

      let relative = parts.length ? parts.join("/") : entry;
      if (nextExport && !extname(relative)) {
        relative += (await stat(resolve(root, relative)).catch(() => null))?.isDirectory()
          ? "/index.html"
          : ".html";
      }
      const type = contentTypes[extname(relative).toLowerCase()];
      if (!type) throw new Error("Unsupported asset");

      // An exported page can have a complete copy beside its sibling pages and assets.
      let file;
      let info;
      for (const base of new Set([pageRoot, root])) {
        const candidate = resolve(base, relative);
        if (!candidate.startsWith(base + sep)) continue;
        if ((await realpath(candidate).catch(() => null)) !== candidate) continue;
        const candidateInfo = await stat(candidate);
        if (!candidateInfo.isFile()) continue;
        file = candidate;
        info = candidateInfo;
        break;
      }
      if (!info) throw new Error("Missing file");
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": info.size,
        "X-Content-Type-Options": "nosniff",
      });
      if (req.method === "HEAD") res.end();
      else {
        const stream = createReadStream(file);
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        stream.pipe(res);
      }
    } catch {
      res.writeHead(404).end("Not found");
    }
  }).listen("/tmp/protokit-app.sock");
}
