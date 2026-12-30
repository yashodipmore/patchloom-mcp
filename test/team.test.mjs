import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboard } from "../dist/dashboard.js";
import { matchOwners } from "../dist/owners.js";
import { duplicates, diagnose } from "../dist/triage.js";
import { Forge } from "../dist/forge.js";
import { PublicError } from "../dist/config.js";

test("GitHub suggests the last matching owners, respecting scope, case and ownerless overrides", () => {
  const result = matchOwners(
    "github",
    [
      "* @all",
      "/src/ @org/dev",
      "*.ts @org/ts @qa # last",
      "/src/public/",
      "/docs/* @docs",
      "!unsupported @ignore",
      "*.js dev@example.com",
    ].join("\n"),
    [
      "src/a.ts",
      "src/public/b.ts",
      "src/main.go",
      "SRC/main.go",
      "docs/readme",
      "docs/sub/a",
    ],
  );
  assert.deepEqual(
    result.matches.map((m) => m.rules[0]?.owners),
    [["@org/ts", "@qa"], [], ["@org/dev"], ["@all"], ["@docs"], ["@all"]],
  );
  assert.deepEqual(result.skippedLines, [6, 7]);
  assert.equal(result.matches[0].rules[0].line, 3);
});
test("GitLab combines section winners and respects default owners", () => {
  const result = matchOwners(
    "gitlab",
    "* @main\n[Web] @org/team\n/src/\n^[Audit][2]\n* @review\n[WEB]\n*.js @js",
    ["src/x.js", "src/x.py"],
  );
  assert.deepEqual(
    result.matches.map((m) => m.rules.flatMap((r) => r.owners)),
    [
      ["@main", "@js", "@review"],
      ["@main", "@org/team", "@review"],
    ],
  );
});
const github = { provider: "github", project: "org/repo" };
test("duplicate check excludes the source issue, retains GitLab MR with the same IID, and shows evidence and pagination", async () => {
  const title = "Crash parsing emoji filename";
  const forge = new Forge(
    { provider: "gitlab", project: "org/team/app" },
    async (_, path, q) => {
      assert.equal(q.page, 2);
      assert.equal(q.per_page, 2);
      assert.ok(!q.search);
      return path.endsWith("issues")
        ? [
            { iid: 3, title },
            { iid: 4, title: "Fix crash parsing filename" },
          ]
        : [
            { iid: 3, title },
            { iid: 99, title: "Unrelated crash" },
          ];
    },
  );
  const result = await duplicates(forge, title, 3, { page: 2, limit: 2 });
  assert.deepEqual(
    result.items.map((i) => [i.kind, i.number, i.score]),
    [
      ["change", 3, 1],
      ["issue", 4, 0.75],
    ],
  );
  assert.equal(result.nextPage, 3);
  assert.equal(result.examined, 4);
  assert.deepEqual(result.items[1].shared, ["crash", "parsing", "filename"]);
});
test("diagnosis handles step timeouts, cancellations, and nonblocking failures separately", async () => {
  const forge = new Forge(github, async (_, path) =>
    path.endsWith("jobs")
      ? {
          jobs: [
            {
              name: "build",
              conclusion: "failure",
              steps: [{ conclusion: "timed_out" }],
            },
          ],
        }
      : { id: 4, conclusion: "failure" },
  );
  const report = await forge.jobs(4, { limit: 3, page: 1 });
  assert.equal(report.items[0].diagnosis.category, "timeout");
  assert.equal(diagnose({ result: "canceled" }).category, "cancelled");
  assert.equal(diagnose({ result: "success" }), undefined);
  const gitlab = new Forge(
    { provider: "gitlab", project: "org/repo" },
    async (_, path) =>
      path.endsWith("jobs")
        ? [
            {
              status: "failed",
              failure_reason: "runner_system_failure",
              allow_failure: true,
            },
          ]
        : { status: "success" },
  );
  const jobs = await gitlab.jobs(3, { limit: 5, page: 1 });
  assert.equal(jobs.diagnosis, undefined);
  assert.equal(jobs.items[0].allowedFailure, true);
  assert.equal(jobs.items[0].diagnosis.category, "infrastructure");
});
const options = {
  provider: "github",
  namespace: "org",
  scope: "organization",
  page: 1,
  limit: 1,
};
test("organization dashboard keeps partial data and rejects outside projects", async () => {
  const result = await dashboard(options, async (_, path, query) => {
    if (path === "/orgs/org/repos") return [{ full_name: "Org/.github" }];
    assert.match(query.q, /repo:Org\/\.github/);
    if (query.q.includes("is:pr")) throw new PublicError("Rate limit reached.");
    return {
      items: [{ number: 7, title: "small fix", labels: ["help wanted"] }],
      incomplete_results: true,
    };
  });
  assert.equal(result.nextPage, 2);
  assert.equal(result.items[0].issues.candidates[0].number, 7);
  assert.equal(result.items[0].issues.incomplete, true);
  assert.match(result.items[0].changes.error, /Rate limit/);
  await assert.rejects(
    dashboard(options, async () => [{ full_name: "org2/app" }]),
    /outside/,
  );
});
test("group dashboard encodes subgroups, skips shared projects and separates drafts", async () => {
  const result = await dashboard(
    { ...options, provider: "gitlab", namespace: "org/sub" },
    async (_, path, query) => {
      if (path.startsWith("/groups/")) {
        assert.equal(path, "/groups/org%2Fsub/projects");
        assert.equal(query.with_shared, "false");
        assert.equal(query.include_subgroups, "true");
        return [{ path_with_namespace: "org/sub/x/app" }];
      }
      return path.endsWith("issues")
        ? []
        : [
            { iid: 1, draft: true },
            { iid: 2, draft: false, title: "Review" },
          ];
    },
  );
  assert.equal(result.items[0].changes.drafts, 1);
  assert.equal(result.items[0].changes.changes[0].number, 2);
});
test("workspace dashboard deduplicates upstream projects and limits queries to the selected namespace", async () => {
  let calls = 0;
  const result = await dashboard(
    { ...options, scope: "workspace" },
    async (_, path, q) => {
      calls++;
      assert.match(q.q, /repo:org\/repo /);
      return { items: [] };
    },
    async () => ({
      projects: [
        { name: "one", upstream: github },
        { name: "two", origin: github },
        { name: "three", origin: { ...github, project: "org2/other" } },
      ],
    }),
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.nextPage, null);
  assert.equal(calls, 2);
});

test("stdio dashboard, duplicate check and CI diagnosis validate structured output", async (t) => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } =
    await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { mkdtempSync, mkdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const root = mkdtempSync(join(tmpdir(), "patchloom-tools-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "sample");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-b", "main"], { cwd });
  execFileSync(
    "git",
    ["remote", "add", "origin", "https://github.com/org/repo.git"],
    { cwd },
  );
  const fake = `globalThis.fetch=async (url)=>{
   if(url.pathname==="/orgs/org/repos") return Response.json([{full_name:"org/repo"}]);
   if(url.pathname==="/search/issues") {
    const q=url.searchParams.get("q");
    if(q.includes("private")) throw Error("Title sent to provider");
    return Response.json({items:q.includes("is:pr")?[]:[{number:1,title:"Crash parsing filename",labels:[]}]});
   }
   if(url.pathname.endsWith("/runs/7/jobs")) return Response.json({jobs:[{name:"test",conclusion:"timed_out"}]});
   if(url.pathname.endsWith("/runs/7")) return Response.json({id:7,conclusion:"failure"});
   throw Error("Unexpected request");
 }`;
  const client = new Client({ name: "team", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        "data:text/javascript," + encodeURIComponent(fake),
        resolve("dist/index.js"),
      ],
      cwd: root,
      env: {
        PATCHLOOM_WORKSPACE: root,
        PATCHLOOM_TOOLS:
          "contribution_dashboard,duplicate_check,pipeline_review",
        PATCHLOOM_GH: "",
        GITHUB_TOKEN: "",
        GH_TOKEN: "",
      },
    }),
  );
  t.after(() => client.close());
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  };
  assert.equal((await client.listTools()).tools.length, 3);
  const board = await call("contribution_dashboard", {
    scope: "organization",
    provider: "github",
    namespace: "org",
  });
  assert.equal(board.items[0].issues.candidates[0].number, 1);
  const matches = await call("duplicate_check", {
    repo: "sample",
    title: "private crash parsing filename",
  });
  assert.equal(matches.items[0].score, 0.75);
  const report = await call("pipeline_review", { repo: "sample", id: 7 });
  assert.equal(report.items[0].diagnosis.category, "timeout");
});
