// Preloaded into the Next.js server (`node --require ./peer-address.cjs server.js`).
//
// Route handlers cannot see the TCP peer address, and Next only fills in
// X-Forwarded-For when the request has none, so the app could not tell Caddy's
// header from one a client made up. This writes the socket's remote address to
// `x-steadum-peer-address` on every request, replacing any value a client sent,
// and sets STEADUM_PEER_HEADER=1 so the app knows the header is trustworthy
// (src/server/auth/client-ip.ts). Without this preload the app ignores it.
"use strict";

// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS preload for `node --require`
const http = require("node:http");

const HEADER = "x-steadum-peer-address";
const emit = http.Server.prototype.emit;

http.Server.prototype.emit = function emitWithPeer(event, request, ...rest) {
  if (event === "request" && request && request.headers) {
    request.headers[HEADER] = (request.socket && request.socket.remoteAddress) || "";
  }
  return emit.call(this, event, request, ...rest);
};

process.env.STEADUM_PEER_HEADER = "1";
