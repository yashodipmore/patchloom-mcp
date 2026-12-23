// Read-only field check. Print metrics and coverage, never issue or patch bodies.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const inputs = process.argv.slice(2);
if (
  !inputs.length ||
  inputs.some((arg) => !/^[\w][\w.-]*:[1-9]\d*:[1-9]\d*$/.test(arg))
) {
  console.error("Usage: node scripts/evaluate.mjs checkout:issue:pr [...]");
  process.exit(1);
}
const client = new Client({ name: "patchloom-evaluation", version: "1" });
const env = { PATCHLOOM_WRITES: "false" };
for (const key of [
  "PATCHLOOM_WORKSPACE",
  "PATCHLOOM_GH",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
]) {
  if (process.env[key] !== undefined) env[key] = process.env[key];
}
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !result.structuredContent)
    throw new Error(
      name +
        " failed. Check checkout, identifiers, provider access and rate limits.",
    );
  return result.structuredContent;
}

async function measure(repo, id, mode) {
  const start = performance.now();
  let bytes = 0,
    calls = 0;
  async function get(name, args = {}) {
    const data = await call(name, { repo, ...args });
    calls++;
    bytes += Buffer.byteLength(JSON.stringify(data));
    return data;
  }
  if (mode === "plan") {
    const plan = await get("orchestrate", { mission: "plan", id });
    const missing = plan.reports.filter((r) => r.error).map((r) => r.role);
    if (missing.length)
      throw new Error("Incomplete plan. Missing " + missing.join(", "));
  } else {
    async function guides() {
      const index = await get("project_guides");
      const paths = ["AGENTS.md", "CONTRIBUTING.md", ".github/CONTRIBUTING.md"];
      await Promise.all(
        index.files
          .filter((f) => paths.includes(f.path))
          .map(({ path }) => get("project_guides", { path })),
      );
    }
    await Promise.all([
      guides(),
      get("project_patterns"),
      get("issue_get", { id }),
      get("discussion", { kind: "issue", id, limit: 5 }),
      get("change_search", { search: "#" + id, limit: 5 }),
    ]);
  }
  return { ms: Math.round(performance.now() - start), calls, bytes };
}

async function evaluate(input, index) {
  const [repo, issue, pr] = input.split(":");
  const result = { repo, issue: Number(issue), pr: Number(pr) };
  for (const mode of index % 2 ? ["plan", "separate"] : ["separate", "plan"])
    result[mode] = await measure(repo, result.issue, mode);
  const review = await call("orchestrate", {
    repo,
    mission: "review",
    id: result.pr,
  });
  const evidence = (role) =>
    review.reports.find((r) => r.role === role)?.evidence;
  const change = evidence("reviewer");
  const tests = evidence("tests");
  const ci = evidence("ci");
  result.review = {
    head: change?.change.sha,
    localHead: tests?.sha,
    inspectedFiles: change?.items.length,
    changedTestExamples: change?.items.filter((f) =>
      tests?.testExamples.includes(f.path),
    ).length,
    failedRun: ci?.failedRun?.run.id,
    requiresAction: ci?.waiting?.id,
    startupFailure: ci?.startup?.id,
    missing: review.reports.filter((r) => r.error).map((r) => r.role),
    warnings: review.warnings,
  };
  if (result.review.missing.length) process.exitCode = 1;
  console.log(JSON.stringify(result));
}
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      env,
    }),
  );
  if ((await call("workspace_list", {})).writesEnabled !== false)
    throw new Error("Read-only mode required.");
  for (const [index, input] of inputs.entries()) await evaluate(input, index);
} finally {
  await client.close();
}
