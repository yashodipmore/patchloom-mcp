import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { validateRegression } from "../dist/regression.js";

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "patchloom-release-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, "sample");
  mkdirSync(cwd);
  const git = (...args) => execFileSync("git", args, { cwd });
  git("init", "-b", "main");
  git("remote", "add", "origin", "https://github.com/org/sample.git");
  writeFileSync(join(cwd, "README.md"), "Test");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "fixture",
  );
  const mock = join(root, "mock.mjs");
  writeFileSync(
    mock,
    `globalThis.fetch=async url=>Response.json(url.pathname.endsWith("/issues/42")?{number:42,state:"open",body:"Bug",assignees:[],labels:[]}:url.pathname.endsWith("/comments")?[]:{items:[]});`,
  );
  return (http = false, env = {}) => {
    const child = spawn(
      process.execPath,
      ["--import", mock, resolve("dist/index.js"), ...(http ? ["--http"] : [])],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          PATCHLOOM_WORKSPACE: root,
          PATCHLOOM_GH: "",
          GITHUB_TOKEN: "",
          GH_TOKEN: "",
          PATCHLOOM_HISTORY: "true",
          PATCHLOOM_HISTORY_DIR: join(root, "state"),
          PATCHLOOM_PORT: "0",
          PATCHLOOM_WRITES: "false",
          ...env,
        },
      },
    );
    t.after(() => child.kill());
    return child;
  };
}
const metadata = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": { sampling: {} },
};
function rpc(child) {
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  return async (method, params = {}) => {
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method,
        id: ++id,
        params: { _meta: metadata, ...params },
      }) + "\n",
    );
    const response = JSON.parse((await lines.next()).value);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  };
}
test(
  "modern discovery, sampling retry, and history across restarts",
  { timeout: 15000 },
  async (t) => {
    const launch = setup(t);
    const first = launch();
    const call = rpc(first);
    assert.ok(
      (await call("server/discover")).supportedVersions.includes("2026-07-28"),
    );
    const args = {
      name: "solve_issue",
      arguments: {
        repo: "sample",
        id: 42,
        source: "function example(){}",
        modelAssistance: true,
      },
    };
    const pending = await call("tools/call", args);
    assert.equal(pending.resultType, "input_required");
    assert.equal(pending.inputRequests.solver.method, "sampling/createMessage");
    const answer = await call("tools/call", {
      ...args,
      inputResponses: {
        solver: {
          role: "assistant",
          model: "fixture",
          content: { type: "text", text: "proposed patch" },
        },
      },
    });
    assert.equal(answer.structuredContent.proposal, "proposed patch");
    first.stdin.end();
    await once(first, "exit");
    const second = launch(false, { PATCHLOOM_TOOLSETS: "history" });
    const read = rpc(second);
    assert.deepEqual(
      (await read("tools/list")).tools.map((t) => t.name),
      ["contribution_history"],
    );
    const result = await read("tools/call", {
      name: "contribution_history",
      arguments: {},
    });
    assert.equal(result.structuredContent.items.length, 1);
    assert.equal(result.structuredContent.items[0].number, 42);
    assert.doesNotMatch(JSON.stringify(result), /example|proposed patch/);
  },
);
test(
  "HTTP rejects invalid credentials and foreign origins and applies the tool allowlist",
  { timeout: 15000 },
  async (t) => {
    const token = randomBytes(32).toString("hex");
    const child = setup(t)(true, {
      PATCHLOOM_HTTP_TOKEN: token,
      PATCHLOOM_TOOLS: "workspace_list",
    });
    const lines = createInterface({ input: child.stderr });
    const [message] = await once(lines, "line");
    const url = message.match(/http:\/\/127\.0\.0\.1:\d+\/mcp/)[0];
    const send = (headers) =>
      fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {},
        }),
      });
    assert.equal((await send({})).status, 401);
    assert.equal((await send({ Authorization: "Bearer invalid" })).status, 401);
    const authorized = { Authorization: "Bearer " + token };
    assert.equal(
      (await send({ ...authorized, Origin: "https://example.org" })).status,
      403,
    );
    const response = await send(authorized);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.match(text, /workspace_list/);
    assert.doesNotMatch(text, /"name":"github_delete_preview"/);
  },
);
test("regression comparison checks workflow, exact revisions and unique job outcomes", async () => {
  const args = {
    job: "unit",
    beforeSha: "a".repeat(40),
    afterSha: "b".repeat(40),
    beforeRun: 1,
    afterRun: 2,
  };
  const states = ["failure", "success"];
  const forge = {
    remote: { project: "org/sample" },
    jobs: async (id) => ({
      run: {
        id,
        sha: id === 1 ? args.beforeSha : args.afterSha,
        workflow: "CI",
      },
      items: [{ name: "unit", result: states[id - 1] }],
    }),
  };
  assert.equal((await validateRegression(forge, args)).verdict, "fail-to-pass");
  states.reverse();
  assert.equal((await validateRegression(forge, args)).verdict, "regression");
  states[1] = "skipped";
  assert.equal((await validateRegression(forge, args)).verdict, "inconclusive");
  await assert.rejects(
    validateRegression(forge, { ...args, afterSha: "c".repeat(40) }),
    /mismatch/,
  );
  await assert.rejects(
    validateRegression(forge, { ...args, job: "missing" }),
    /unique/,
  );
});
