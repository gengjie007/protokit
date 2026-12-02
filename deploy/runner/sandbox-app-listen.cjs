const { Server } = require("node:net");

const listen = Server.prototype.listen;
Server.prototype.listen = function (options, ...args) {
  const port =
    typeof options === "object" && options !== null ? options.port : options;
  if (String(port) !== "3001") return listen.call(this, options, ...args);

  // Preserve the app's readiness callback while replacing its TCP listener.
  const callback = args.find((value) => typeof value === "function");
  const socket = { path: "/tmp/protokit-app.sock" };
  return callback
    ? listen.call(this, socket, callback)
    : listen.call(this, socket);
};
