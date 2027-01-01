// A small local HTTP server standing in for the download hosts (the NuGet feeds and GitHub
// releases), so the downloaders can be tested against the failures real networks produce: a
// tampered file, a connection that drops half-way, one that stalls, a 404, a feed that is down.

import * as http from "node:http";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";

export type Route =
  | { kind: "file"; body: Buffer; contentLength?: boolean }
  /** The body gzip-compressed (content-encoding: gzip), its content-length the compressed size, as raw.githubusercontent.com sends. */
  | { kind: "gzip"; body: Buffer }
  | { kind: "json"; body: unknown }
  | { kind: "status"; status: number }
  /** Sends the headers and `sendBytes` of the body, then goes quiet without closing. */
  | { kind: "stall"; body: Buffer; sendBytes: number }
  /** Never answers at all (no headers). */
  | { kind: "silent" }
  /** Announces the full length, sends `sendBytes`, then drops the connection. */
  | { kind: "partial"; body: Buffer; sendBytes: number };

export interface FakeFeed {
  readonly url: string;
  readonly requests: string[];
  route(path: string, route: Route): void;
  /** A NuGet v3 service index at `<feed>/index.json` pointing at `<feed>/flat/`. */
  nugetFeed(feed: string): { indexUrl: string; flatPath: (idLower: string, version: string) => string };
  close(): Promise<void>;
}

export async function startFakeFeed(): Promise<FakeFeed> {
  const routes = new Map<string, Route>();
  const requests: string[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    requests.push(path);
    const route = routes.get(path);
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    switch (route.kind) {
      case "file": {
        const headers: http.OutgoingHttpHeaders = { "content-type": "application/octet-stream" };
        if (route.contentLength !== false) {
          headers["content-length"] = route.body.length;
        }
        res.writeHead(200, headers);
        res.end(route.body);
        return;
      }
      case "gzip": {
        const zipped = gzipSync(route.body);
        res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "content-length": zipped.length });
        res.end(zipped);
        return;
      }
      case "json":
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(route.body));
        return;
      case "status":
        res.writeHead(route.status).end();
        return;
      case "stall":
        res.writeHead(200, { "content-length": route.body.length });
        res.write(route.body.subarray(0, route.sendBytes));
        return;
      case "silent":
        return;
      case "partial":
        res.writeHead(200, { "content-length": route.body.length });
        res.write(route.body.subarray(0, route.sendBytes), () => req.socket.destroy());
        return;
    }
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    requests,
    route: (path, route) => routes.set(path, route),
    nugetFeed(feed) {
      routes.set(`/${feed}/index.json`, {
        kind: "json",
        body: { version: "3.0.0", resources: [{ "@id": `${url}/${feed}/flat/`, "@type": "PackageBaseAddress/3.0.0" }] },
      });
      return {
        indexUrl: `${url}/${feed}/index.json`,
        flatPath: (idLower, version) => `/${feed}/flat/${idLower}/${version}/${idLower}.${version}.nupkg`,
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) {
          s.destroy();
        }
        server.close(() => resolve());
      }),
  };
}
