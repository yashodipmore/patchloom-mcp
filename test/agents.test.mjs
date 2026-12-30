import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CreateMessageRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const root = mkdtempSync(join(tmpdir(), "patchloom-team-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.PATCHLOOM_WORKSPACE = root;
const { orchestrate } = await import("../dist/orchestrator.js");
const { Forge } = await import("../dist/forge.js");
const { repository } = await import("../dist/workspace.js");
const cwd = join(root, "sample");
mkdirSync(cwd);
const git = (...args) => execFileSync("git", args, { cwd });
git("init", "-b", "main");
git("remote", "add", "origin", "https://github.com/me/sample.git");
git("remote", "add", "upstream", "https://github.com/org/sample.git");
writeFileSync(
  join(cwd, "CONTRIBUTING.md"),
  "You must sign off commits.\n" +
    "Run tests.\n".repeat(16) +
    "Ask before you start.\nAdd a disclaimer for AI-assisted work.",
);
writeFileSync(
  join(cwd, "CONTRIBUTOR_LICENSE_AGREEMENT"),
  "Contributor agreement",
);
for (let n = 0; n < 20; n++)
  writeFileSync(join(cwd, "another" + n + ".test.ts"), "");
writeFileSync(join(cwd, "feature.test.ts"), "");
git("add", ".");
git(
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.org",
  "-c",
  "commit.gpgSign=false",
  "commit",
  "-m",
  "fixture",
);
const local = await repository("sample");
const task = { repo: "sample", directory: "", modelAssistance: false };
const sha = "c".repeat(40);

test("rate limit responses distinguish retry hints from permission errors", async (t) => {
  const forge = new Forge({ provider: "gitlab", project: "sample/repo" });
  const responses = [
    new Response("private", { status: 403, headers: { "retry-after": "12" } }),
    new Response("private", { status: 429 }),
    new Response("private", { status: 403 }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  await assert.rejects(forge.project(), /Rate limit reached.*12 seconds\.$/);
  await assert.rejects(forge.project(), /Rate limit reached.*later\.$/);
  await assert.rejects(forge.project(), /Check permissions and rate limits\.$/);
});

test("scout excludes assigned issues, explains ranking and checks the leading candidate for overlap", async () => {
  const queries = [];
  const forge = new Forge(local.upstream, async (_, path, query) => {
    queries.push(query.q);
    if (query.q.includes("is:pr"))
      return { items: [{ number: 15, title: "Fix #10" }] };
    return {
      items: [
        { number: 9, labels: ["bug"] },
        { number: 10, labels: ["help wanted"], reactions: { "+1": 8 } },
        { number: 11, labels: ["critical"], assignees: [{ login: "a" }] },
        {
          number: 12,
          labels: ["status:team-assigned", "critical", "help wanted"],
          reactions: { "+1": 10 },
        },
      ],
    };
  });
  const result = await orchestrate(
    { ...task, mission: "discover" },
    undefined,
    local,
    forge,
  );
  const scout = result.reports.find((r) => r.role === "scout");
  assert.deepEqual(
    scout.evidence.candidates.map((i) => i.number),
    [10, 9],
  );
  assert.match(queries[1], /#10/);
  assert.match(result.recommendation, /competing/);
  assert.equal(result.handoffs[1].arguments.id, 10);
  assert.equal(result.warnings.length, 0);
  assert.ok(result.blockers.some((message) => message.includes("line 18")));
});

test("team-owned issues can have empty assignees and policy can be late in the guide", async () => {
  const forge = new Forge(local.upstream, async (_, path) => {
    if (path.endsWith("/issues/5"))
      return {
        number: 5,
        state: "open",
        assignees: [],
        labels: [{ name: "status:team-assigned" }],
      };
    return path.endsWith("/comments") ? [] : { items: [] };
  });
  const result = await orchestrate(
    { ...task, mission: "plan", id: 5 },
    undefined,
    local,
    forge,
  );
  assert.match(result.recommendation, /team-assigned/);
  const rules = result.reports.find((r) => r.role === "policy").evidence;
  assert.ok(rules.sources[0].excerpts.some((e) => e.line === 19));
  assert.deepEqual(rules.agreements, ["CONTRIBUTOR_LICENSE_AGREEMENT"]);
});

test("review finds a late failing workflow ahead of approval gates and ranks tests by path", async () => {
  const gates = Array.from({ length: 18 }, (_, i) => ({
    id: i + 1,
    head_sha: sha,
    conclusion: "action_required",
  }));
  const runs = [...gates, { id: 19, head_sha: sha, conclusion: "failure" }];
  const forge = new Forge(local.upstream, async (_, path, query) => {
    if (path.endsWith("/pulls/7"))
      return { number: 7, head: { sha }, base: { ref: "main" } };
    if (path.endsWith("/files"))
      return [{ filename: "feature.ts", patch: "+test" }];
    if (path.endsWith("/comments")) return [];
    if (path.endsWith("/actions/runs"))
      return { workflow_runs: runs.slice(0, query.per_page) };
    if (path.endsWith("/19")) return runs.at(-1);
    if (path.endsWith("/19/jobs"))
      return {
        jobs: [
          {
            name: "Typecheck",
            conclusion: "failure",
            steps: [{ name: "Compile", conclusion: "failure" }],
          },
        ],
      };
    throw Error("Unexpected lookup");
  });
  const run = () =>
    orchestrate({ ...task, mission: "review", id: 7 }, undefined, local, forge);
  const result = await run();
  assert.match(result.recommendation, /19.*Typecheck.*Compile/);
  assert.equal(
    result.reports.find((r) => r.role === "tests").evidence.testExamples[0],
    "feature.test.ts",
  );
  runs.pop();
  const waiting = await run();
  assert.match(waiting.recommendation, /requires action/);
  assert.equal(
    waiting.reports.find((r) => r.role === "ci").evidence.failedRun,
    undefined,
  );
  runs.push({ id: 20, head_sha: sha, conclusion: "startup_failure" });
  assert.match((await run()).recommendation, /failed to start/);
  runs.push(...gates);
  const next = (await run()).handoffs.find(
    (entry) => entry.tool === "pipeline_list",
  );
  assert.deepEqual(next.arguments, { repo: "sample", sha, page: 3, limit: 15 });
});

test("review delegates only matching CI runs and retains evidence when discussions fail", async () => {
  const requests = [];
  const forge = new Forge(local.upstream, async (_, path, query, body) => {
    assert.equal(body, undefined);
    requests.push(path);
    if (path.endsWith("/pulls/4"))
      return { number: 4, head: { sha }, base: { ref: "main" } };
    if (path.endsWith("/files")) return [{ filename: "binary" }];
    if (path.endsWith("/comments")) throw Error("sensitive");
    if (path.endsWith("/actions/runs")) {
      assert.equal(query.head_sha, sha);
      return {
        workflow_runs: [
          { head_sha: "old", id: 30, conclusion: "failure" },
          { head_sha: sha, id: 31, conclusion: "failure" },
        ],
      };
    }
    if (path.endsWith("/31")) return { id: 31, head_sha: sha };
    if (path.endsWith("/31/jobs"))
      return { jobs: [{ name: "tests", conclusion: "failure" }] };
    throw Error("unexpected");
  });
  const result = await orchestrate(
    { ...task, mission: "review", id: 4 },
    undefined,
    local,
    forge,
  );
  assert.equal(
    requests.some((path) => path.includes("/30")),
    false,
  );
  assert.match(result.recommendation, /failed run 31/);
  assert.match(result.warnings.join(" "), /partial/);
  assert.match(result.warnings.join(" "), /discussion unavailable/);
  assert.match(result.warnings.join(" "), /No local test examples/);
  assert.doesNotMatch(JSON.stringify(result), /sensitive/);
});

test("plan flags assignment and handles a missing sampling client", async () => {
  const forge = new Forge(local.upstream, async (_, path) => {
    if (path.endsWith("/issues/4"))
      return { number: 4, state: "open", assignees: [{ login: "other" }] };
    return path.endsWith("/comments") ? [] : { items: [] };
  });
  const result = await orchestrate(
    { ...task, mission: "plan", id: 4, modelAssistance: true },
    undefined,
    local,
    forge,
  );
  assert.match(result.recommendation, /assignee/);
  assert.match(result.warnings.join(" "), /sampling unavailable/);
  await assert.rejects(orchestrate({ ...task, mission: "plan" }), /id/);
  await assert.rejects(
    orchestrate({ ...task, mission: "discover", id: 4 }),
    /id/,
  );
});

test("stdio specialists request separate samples only on opt-in and tolerate a declined request", async (t) => {
  const client = new Client(
    { name: "sampling-test", version: "1" },
    { capabilities: { sampling: {} } },
  );
  const requests = [];
  client.setRequestHandler(CreateMessageRequestSchema, async ({ params }) => {
    requests.push(params);
    if (params.systemPrompt.includes("readiness")) throw Error("declined");
    return {
      role: "assistant",
      content: { type: "text", text: "See CONTRIBUTING.md" },
      model: "fixture",
    };
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/index.js")],
      env: { PATCHLOOM_WORKSPACE: root, PATCHLOOM_WRITES: "false" },
    }),
  );
  t.after(() => client.close());
  const call = async (modelAssistance) =>
    client.callTool({
      name: "orchestrate",
      arguments: { repo: "sample", mission: "prepare", modelAssistance },
    });
  const plain = await call(false);
  assert.match(plain.structuredContent.recommendation, /origin\/HEAD/);
  assert.equal(requests.length, 0);
  assert.equal(plain.structuredContent.reports.length, 4);
  assert.match(
    plain.structuredContent.reports.find((r) => r.role === "scope").error,
    /Cannot resolve/,
  );
  const response = await call(true);
  assert.equal(requests.length, 3);
  assert.equal(new Set(requests.map((r) => r.systemPrompt)).size, 3);
  assert.ok(requests.every((r) => r.includeContext === "none" && !r.tools));
  const { reports } = response.structuredContent;
  assert.equal(reports.filter((r) => r.analysis).length, 2);
  assert.ok(reports.find((r) => r.role === "readiness").analysisError);
  assert.ok(
    reports
      .find((r) => r.role === "policy")
      .evidence.sources[0].excerpts.some((e) => e.line === 1),
  );
});
