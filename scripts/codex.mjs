import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { workspace } from "../dist/config.js";

const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const overrides = [
  "-c",
  "mcp_servers.patchloom.command=" + JSON.stringify(process.execPath),
  "-c",
  "mcp_servers.patchloom.args=[" + JSON.stringify(entry) + "]",
];
const child = spawn("codex", [...overrides, ...process.argv.slice(2)], {
  cwd: workspace,
  stdio: "inherit",
});
child.on("error", () => {
  console.error("Could not start Codex. Check that codex is on PATH.");
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
