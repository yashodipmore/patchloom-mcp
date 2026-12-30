import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "patchloom-impact-"));
  const repo = join(root, "sample");
  mkdirSync(repo);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.org",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      { cwd: repo, encoding: "utf8" },
    ).trim();
  const write = (path, content) => writeFileSync(join(repo, path), content);
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-b", "main");
  git("remote", "add", "origin", "git@gitlab.com:me/sample.git");
  git("remote", "add", "upstream", "https://gitlab.com/org/team/sample.git");
  mkdirSync(join(repo, "lib"));
  write("lib/AGENTS.md", "Tests required");
  write("lib/test_widget.py", "pass");
  write("old", "original\n");
  const start = commit();
  git("update-ref", "refs/remotes/origin/main", start);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("switch", "-qc", "feature");
  const client = new Client({ name: "impact", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/index.js")],
      cwd: root,
      env: {
        PATCHLOOM_WORKSPACE: root,
        PATCHLOOM_TOOLSETS: "local,workflows",
        PATCHLOOM_WRITES: "false",
      },
    }),
  );
  t.after(() => client.close());
  const call = (args = {}, name = "branch_impact") =>
    client.callTool({ name, arguments: { repo: "sample", ...args } });
  return { client, call, git, write, commit, start };
}

test("branch_impact separates target drift from committed work and pages rename and binary metadata", async (t) => {
  const { client, call, git, write, commit, start } = await fixture(t);
  const tool = (await client.listTools()).tools.find(
    (t) => t.name === "branch_impact",
  );
  assert.equal(tool.annotations.openWorldHint, false);
  assert.equal(tool.annotations.readOnlyHint, true);
  git("switch", "-q", "main");
  write("target-only", "upstream\n");
  const baseSha = commit();
  git("update-ref", "refs/remotes/upstream/main", baseSha);
  git(
    "symbolic-ref",
    "refs/remotes/upstream/HEAD",
    "refs/remotes/upstream/main",
  );
  git("switch", "-q", "feature");
  git("mv", "old", "lib/renamed\twith\nspaces ");
  write("lib/widget.py", "private implementation\n");
  write("asset", Buffer.from([0, 1, 2]));
  const head = commit();
  write("unstaged", "ignored");
  write("staged", "ignored");
  git("add", "staged");
  const first = (await call({ limit: 1 })).structuredContent;
  assert.equal(first.base, "upstream/HEAD");
  assert.equal(first.baseSha, baseSha);
  assert.equal(first.head, head);
  assert.equal(first.mergeBase, start);
  assert.deepEqual(
    [
      first.ahead,
      first.behind,
      first.total,
      first.additions,
      first.deletions,
      first.binaryFiles,
    ],
    [1, 1, 3, 1, 0, 1],
  );
  assert.deepEqual(first.files, [
    { path: "asset", additions: null, deletions: null },
  ]);
  assert.equal(first.nextOffset, 1);
  const rest = (await call({ offset: first.nextOffset })).structuredContent;
  assert.equal(rest.nextOffset, null);
  assert.equal(rest.files[0].previousPath, "old");
  assert.equal(rest.files[0].path, "lib/renamed\twith\nspaces ");
  assert.equal(rest.files[1].path, "lib/widget.py");
  assert.deepEqual(rest.testExamples, ["lib/test_widget.py"]);
  assert.deepEqual(rest.ancestorRules, ["lib/AGENTS.md"]);
  assert.doesNotMatch(JSON.stringify(rest), /private implementation/);
  const result = (await call({ mission: "prepare" }, "orchestrate"))
    .structuredContent;
  assert.match(result.recommendation, /working tree/);
  assert.match(result.warnings.join(" "), /absent from HEAD/);
  assert.ok(result.handoffs.some((h) => h.arguments.path === "lib/AGENTS.md"));
  assert.deepEqual(
    result.reports.find((r) => r.role === "tests").evidence.testExamples,
    rest.testExamples,
  );
});

test("prepare blocks empty changes and handles missing targets without silently switching forks", async (t) => {
  const { call, git, write, commit } = await fixture(t);
  for (const base of [
    "main",
    "origin/../main",
    "origin/main~2",
    "origin/main:foo",
    "--help",
  ])
    assert.ok((await call({ base })).isError);
  assert.match((await call()).content[0].text, /Cannot resolve upstream\/HEAD/);
  const base = "origin/main";
  const empty = (await call({ base })).structuredContent;
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.testExamples, []);
  assert.match(
    (await call({ mission: "prepare", base }, "orchestrate")).structuredContent
      .recommendation,
    /No committed changes/,
  );
  assert.ok((await call({ mission: "discover", base }, "orchestrate")).isError);
  for (let i = 0; i < 26; i++) write("file" + i, "line\n");
  commit();
  const result = (await call({ mission: "prepare", base }, "orchestrate"))
    .structuredContent;
  assert.deepEqual(
    result.handoffs.find((h) => h.tool === "branch_impact").arguments,
    { repo: "sample", base, offset: 25 },
  );
  assert.match(result.warnings.join(" "), /25 of 26/);
  git("switch", "--orphan", "unrelated", "-q");
  write("other", "unrelated");
  commit();
  assert.match((await call({ base })).content[0].text, /common ancestor/);
});

test("reviewer suggestions use target CODEOWNERS even when the feature rewrites it", async (t) => {
  const { call, write, git, commit } = await fixture(t);
  const base = "origin/main";
  assert.match(
    (await call({ base }, "reviewer_suggestions")).content[0].text,
    /No CODEOWNERS/,
  );
  write("CODEOWNERS", "* @original\n/lib/ @backend");
  const sha = commit();
  git("update-ref", "refs/remotes/origin/main", sha);
  write("CODEOWNERS", "* @replacement");
  write("lib/new.py", "pass");
  commit();
  const result = (await call({ base }, "reviewer_suggestions"))
    .structuredContent;
  assert.equal(result.baseSha, sha);
  assert.deepEqual(result.reviewers, ["@original", "@backend"]);
  assert.equal(result.source, "CODEOWNERS");
});
