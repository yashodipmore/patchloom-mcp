import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler, inputRequired } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";

// The conformance CLI takes a URL and no credentials. Use a disposable, local-only fixture.
const root = await mkdtemp(join(tmpdir(), "patchloom-spec-"));
Object.assign(process.env, {
  PATCHLOOM_WORKSPACE: root,
  PATCHLOOM_WRITES: "false",
  PATCHLOOM_TOOLSETS: "local",
  PATCHLOOM_TOOLS: "workspace_list",
  PATCHLOOM_HISTORY: "false",
  GITHUB_TOKEN: "",
  GH_TOKEN: "",
  GITLAB_TOKEN: "",
  PATCHLOOM_GH: "",
});
const { makeServer } = await import("../dist/server.js");
// The official stateless scenario calls these fixture names to exercise SDK behavior.
function diagnosticServer() {
  const server = makeServer();
  server.registerTool("test_missing_capability", {}, () =>
    inputRequired({
      inputRequests: {
        sample: inputRequired.createMessage({
          messages: [{ role: "user", content: { type: "text", text: "Test" } }],
          maxTokens: 10,
        }),
      },
    }),
  );
  server.registerTool("test_streaming_elicitation", {}, () =>
    inputRequired({
      inputRequests: {
        confirm: inputRequired.elicit({
          message: "Confirm",
          requestedSchema: {
            type: "object",
            properties: { confirmed: { type: "boolean" } },
          },
        }),
      },
    }),
  );
  server.registerTool("test_logging_tool", {}, async (ctx) => {
    await ctx.mcpReq.log("info", "Conformance test");
    return { content: [{ type: "text", text: "Done" }] };
  });
  return server;
}
const handler = toNodeHandler(createMcpHandler(diagnosticServer));
const server = createServer((req, res) => void handler(req, res));
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  for (const scenario of ["server-initialize", "server-stateless"]) {
    const args = [
      "server",
      "--url",
      "http://127.0.0.1:" + server.address().port + "/mcp",
      "--scenario",
      scenario,
      "--output-dir",
      root,
    ];
    const child = spawn(
      "npx",
      ["--yes", "@modelcontextprotocol/conformance@0.2.0", ...args],
      { stdio: "inherit" },
    );
    const [code] = await once(child, "exit");
    if (code !== 0) process.exitCode = 1;
  }
} finally {
  server.close();
  server.closeAllConnections();
  await rm(root, { recursive: true, force: true });
}
