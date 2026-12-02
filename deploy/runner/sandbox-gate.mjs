import { createServer, request } from "node:http";

createServer((req, res) => {
  const headers = { ...req.headers };
  for (const name of ["x-protokit-preview", "connection", "upgrade"])
    delete headers[name];
  const upstream = request(
    {
      socketPath: "/tmp/protokit-app.sock",
      path: req.url,
      method: req.method,
      headers,
    },
    (reply) => {
      reply.headers["cache-control"] = "private, no-store";
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.setTimeout(60_000, () => upstream.destroy());
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end("Application unavailable");
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}).listen(3000, "0.0.0.0");
