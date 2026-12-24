import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("real stdio session discovers checkouts, constrains guide reads and exposes previews", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "patchloom-test-"));
  const repo = join(root, "sample");
  const git = (...args) => execFileSync("git", args, { cwd: repo });
  mkdirSync(repo);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git("init", "-b", "main");
  git("remote", "add", "origin", "git@github.com:me/sample.git");
  git("remote", "add", "upstream", "https://github.com/org/sample.git");
  writeFileSync(join(repo, "CONTRIBUTING.md"), "x".repeat(12001));
  writeFileSync(join(repo, ".env"), "PRIVATE=value");
  symlinkSync(".env", join(repo, "README.md"));
  symlinkSync(repo, join(root, "alias"));
  mkdirSync(join(repo, "core"));
  writeFileSync(join(repo, "core", "AGENTS.md"), "Try the tests");
  writeFileSync(join(repo, "core", "test_unit.py"), "");
  git("add", "-f", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "test: fixture",
  );
  const client = new Client({ name: "tests", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/index.js")],
      cwd: root,
      env: {
        PATCHLOOM_WORKSPACE: root,
        PATCHLOOM_WRITES: "false",
        PATCHLOOM_GH: "",
      },
    }),
  );
  t.after(() => client.close());
  const call = (name, args = {}) =>
    client.callTool({ name, arguments: { repo: "sample", ...args } });
  const tools = (await client.listTools()).tools;
  assert.ok(tools.every((tool) => tool.inputSchema && tool.outputSchema));
  assert.deepEqual(
    tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name),
    ["publish"],
  );
  assert.equal(
    tools.find((t) => t.name === "publish").annotations.destructiveHint,
    true,
  );
  assert.equal(tools.filter((t) => t.name.startsWith("github_")).length, 14);
  assert.ok(
    (
      await client.callTool({
        name: "github_delete_preview",
        arguments: { project: "org/.." },
      })
    ).isError,
  );
  assert.equal((await client.listPrompts()).prompts.length, 5);
  assert.match(
    (
      await client.getPrompt({
        name: "start_contribution",
        arguments: { repo: "sample" },
      })
    ).messages[0].content.text,
    /issue_search/,
  );
  assert.match(
    (await client.readResource({ uri: "patchloom://playbook" })).contents[0]
      .text,
    /approval/,
  );
  const data = (
    await client.callTool({ name: "workspace_list", arguments: {} })
  ).structuredContent;
  assert.deepEqual(
    data.projects.map((project) => project.name),
    ["sample"],
  );
  assert.equal(data.writesEnabled, false);
  assert.equal((await call("local_preflight")).structuredContent.clean, true);
  const patterns = (await call("project_patterns", { directory: "core" }))
    .structuredContent;
  assert.deepEqual(patterns.ancestorRules, ["core/AGENTS.md"]);
  assert.deepEqual(patterns.testExamples, ["core/test_unit.py"]);
  const guides = (await call("project_guides")).structuredContent;
  assert.deepEqual(
    guides.files.map((file) => file.path),
    ["CONTRIBUTING.md", "core/AGENTS.md"],
  );
  const path = "CONTRIBUTING.md";
  assert.equal(
    (await call("project_guides", { path })).structuredContent.nextOffset,
    12000,
  );
  assert.equal(
    (await call("project_guides", { path, offset: 12000 })).structuredContent
      .text,
    "x",
  );
  for (const path of [".env", "README.md", "../.env"])
    assert.ok((await call("project_guides", { path })).isError);
  for (const repo of ["alias", "../sample"])
    assert.ok((await call("local_preflight", { repo })).isError);
  const result = (
    await call("issue_preview", { title: "Reproduction", body: "Details" })
  ).structuredContent;
  assert.equal(result.preview.project, "org/sample");
  assert.equal(result.publishing, "disabled");
  assert.equal(result.confirmationId, undefined);

  // Reuse the same server so these checks exercise a populated tree cache.
  writeFileSync(join(repo, path), "Updated");
  assert.equal((await call("local_preflight")).structuredContent.clean, false);
  assert.equal(
    (await call("project_guides", { path })).structuredContent.nextOffset,
    12000,
  );
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-am",
    "test: change guide",
  );
  const updated = (await call("project_guides", { path })).structuredContent;
  assert.notEqual(updated.sha, guides.sha);
  assert.equal(updated.text, "Updated");
  assert.equal((await call("local_preflight")).structuredContent.clean, true);
});
