import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import {
  createMcpHandler,
  type McpServerFactory,
} from "@modelcontextprotocol/server";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";

export function startHttp(
  factory: McpServerFactory,
  token: string | undefined,
  port: number,
) {
  if (!token || !/^[\x21-\x7e]{32,}$/.test(token))
    throw new Error(
      "Set PATCHLOOM_HTTP_TOKEN to a dedicated bearer token of at least 32 characters.",
    );
  const expected = Buffer.from("Bearer " + token);
  const handle = toNodeHandler(createMcpHandler(factory));
  const host = localhostHostValidation(),
    origin = localhostOriginValidation();
  const server = createServer((req, res) => {
    if (!host(req, res) || !origin(req, res)) return;
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res
        .writeHead(401, { "WWW-Authenticate": 'Bearer realm="Patchloom"' })
        .end();
      return;
    }
    void handle(req, res);
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.error(
        "Patchloom listening on http://127.0.0.1:" + address.port + "/mcp",
      );
  });
  return server;
}
