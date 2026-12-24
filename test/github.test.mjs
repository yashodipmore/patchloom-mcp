import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
const root = mkdtempSync(join(tmpdir(), "patchloom-gh-"));
after(() => rmSync(root, { recursive: true, force: true }));
process.env.PATCHLOOM_WORKSPACE = root;
process.env.GITHUB_TOKEN = "test-token";
const { GitHub, actions } = await import("../dist/github.js");
const { Publisher } = await import("../dist/publish.js");
const { request } = await import("../dist/http.js");
const project = "org/test";
const sha = "a".repeat(40);
const pr = { project, id: 1, reviewedSha: sha };
function setup() {
  const writes = [];
  const state = {
    actor: "dev",
    repoId: 7,
    admin: true,
    head: sha,
    base: sha,
    attempt: 1,
    ignore: false,
  };
  const send = async (_, path, query, body, method) => {
    if (method) {
      writes.push({ method, path, body });
      if (path.endsWith("/merge")) return { merged: true, sha };
      if (path.endsWith("/assignees"))
        return {
          assignees:
            method === "DELETE" || state.ignore ? [] : [{ login: "dev" }],
        };
      if (path.includes("/issues/1/labels"))
        return method === "DELETE" ? [] : [{ name: "kind/bug" }];
      return {};
    }
    assert.equal(body, undefined);
    if (path === "/user") return { id: 9, login: state.actor };
    if (path.endsWith("/labels/bug"))
      return { id: 19, name: "bug", color: "000000" };
    if (path === "/repos/" + project)
      return {
        id: state.repoId,
        full_name: project,
        permissions: { admin: state.admin },
        default_branch: "main",
      };
    if (path.endsWith("/branches/main")) return { commit: { sha: state.base } };
    if (path.endsWith("/pulls/1"))
      return {
        state: "open",
        draft: false,
        user: { login: "author" },
        head: { sha: state.head },
        base: { sha: state.base, ref: "main" },
      };
    if (path.endsWith("/issues/1")) return { id: 2 };
    if (path.endsWith("/runs/3"))
      return {
        status: "completed",
        conclusion: "failure",
        run_attempt: state.attempt,
        head_sha: sha,
      };
    if (path.endsWith("/matching-refs/heads/fix/one")) return [];
    assert.fail("unexpected request " + path);
  };
  const github = new GitHub(send);
  const publisher = new Publisher(true);
  async function preview(action, fields) {
    const args = z.strictObject(actions[action]).parse(fields);
    return publisher.preview(await github.prepare({ ...args, action }));
  }
  async function publish(action, fields) {
    const value = await preview(action, fields);
    return publisher.publish(value.confirmationId);
  }
  return { state, writes, publisher, preview, publish };
}

test("repository and notification listings paginate and omit unrelated private fields", async () => {
  const github = new GitHub(async (_, path, query, body, method) => {
    assert.equal(method, undefined);
    assert.equal(body, undefined);
    assert.equal(query.per_page, 1);
    if (path === "/user/repos") {
      assert.equal(query.affiliation, "owner");
      return [{ full_name: project, private: true, secret: "omit" }];
    }
    assert.equal(path, "/notifications");
    assert.equal(query.all, "false");
    return [
      {
        id: "1",
        repository: { full_name: project },
        subject: { title: "comment" },
        secret: "omit",
      },
    ];
  });
  const p = { limit: 1, page: 1 };
  for (const result of [
    await github.repositories({ ...p, ownedOnly: true }),
    await github.notifications({ ...p, all: false, participating: false }),
  ]) {
    assert.equal(result.items[0].project, project);
    assert.equal(result.nextPage, 2);
    assert.ok(!JSON.stringify(result).includes("omit"));
  }
});
test("personal creation, forks and branches use fixed destinations and no writes during preview", async () => {
  const { preview, publisher, publish, writes, state } = setup();
  const create = await preview("create", { name: "demo" });
  assert.equal(create.preview.project, "dev/demo");
  assert.equal(create.preview.body.private, true);
  assert.equal(writes.length, 0);
  create.preview.body.private = false;
  await publisher.publish(create.confirmationId);
  assert.equal(writes[0].body.private, true);
  assert.equal(writes[0].path, "/user/repos");
  await publish("fork", { project });
  assert.equal(writes[1].path, "/repos/org/test/forks");
  await publish("branch", { project, branch: "fix/one" });
  assert.deepEqual(writes[2].body, { ref: "refs/heads/fix/one", sha });
  const b = await preview("branch", { project, branch: "fix/two" });
  state.base = "b".repeat(40);
  await assert.rejects(publisher.publish(b.confirmationId), /changed/);
  assert.equal(writes.length, 3);
});
test("approval and merge are separate, bound to head and base, and reject self approval", async () => {
  const { preview, publisher, publish, writes, state } = setup();
  await publish("approve", pr);
  assert.equal(writes[0].body.commit_id, sha);
  assert.equal(writes[0].body.event, "APPROVE");
  await publish("merge", { ...pr, method: "squash" });
  assert.deepEqual(writes[1], {
    method: "PUT",
    path: "/repos/org/test/pulls/1/merge",
    body: { sha, merge_method: "squash" },
  });
  let pending = await preview("merge", pr);
  state.base = "b".repeat(40);
  await assert.rejects(publisher.publish(pending.confirmationId), /changed/);
  pending = await preview("approve", pr);
  state.head = "c".repeat(40);
  await assert.rejects(publisher.publish(pending.confirmationId), /moved/);
  state.actor = "author";
  state.head = sha;
  await assert.rejects(preview("approve", pr), /own PR/);
  assert.equal(writes.length, 2);
});
test("labels and assignment operations preserve unrelated items and verify results", async () => {
  const { publish, writes, state } = setup();
  for (const operation of ["add", "remove"]) {
    await publish("label", { project, id: 1, operation, label: "kind/bug" });
    await publish("assignees", {
      project,
      id: 1,
      operation,
      assignees: ["dev"],
    });
  }
  assert.deepEqual(
    writes.map((w) => w.method),
    ["POST", "POST", "DELETE", "DELETE"],
  );
  assert.equal(writes[2].path, "/repos/org/test/issues/1/labels/kind%2Fbug");
  assert.equal(writes[2].body, undefined);
  assert.deepEqual(writes[3].body, { assignees: ["dev"] });
  state.ignore = true;
  await assert.rejects(
    publish("assignees", {
      project,
      id: 1,
      operation: "add",
      assignees: ["dev"],
    }),
    /did not apply/,
  );
});
test("repository label definitions have separate routes from issue labels", async () => {
  const { publish, writes } = setup();
  const args = { project, label: "bug" };
  await publish("definition", { ...args, operation: "create" });
  await publish("definition", {
    ...args,
    operation: "update",
    color: "ff0000",
    newName: "bugfix",
  });
  await publish("definition", { ...args, operation: "delete" });
  assert.deepEqual(
    writes.map((w) => [w.method, w.path]),
    [
      ["POST", "/repos/org/test/labels"],
      ["PATCH", "/repos/org/test/labels/bug"],
      ["DELETE", "/repos/org/test/labels/bug"],
    ],
  );
  assert.equal(writes[1].body.new_name, "bugfix");
  assert.equal(writes[2].body, undefined);
});
test("workflow retries target the selected attempt and default to failed jobs", async () => {
  const { preview, publisher, publish, writes, state } = setup();
  const args = { project, runId: 3 };
  await publish("rerun", args);
  await publish("rerun", { ...args, scope: "all" });
  assert.deepEqual(
    writes.map((w) => w.path.split("/").at(-1)),
    ["rerun-failed-jobs", "rerun"],
  );
  const pending = await preview("rerun", args);
  state.attempt++;
  await assert.rejects(publisher.publish(pending.confirmationId), /changed/);
  assert.equal(writes.length, 2);
});
test("deletion requires admin, explicit matching name and unchanged account and repository identity", async () => {
  const { preview, publisher, writes, state } = setup();
  const prepare = async () =>
    (await preview("delete", { project })).confirmationId;
  for (const name of [undefined, "wrong/repo"]) {
    const id = await prepare();
    await assert.rejects(publisher.publish(id, name), /mismatch/);
    await assert.rejects(publisher.publish(id, project), /consumed/);
  }
  let id = await prepare();
  state.actor = "different";
  await assert.rejects(publisher.publish(id, project), /changed/);
  id = await prepare();
  state.repoId++;
  await assert.rejects(publisher.publish(id, project), /changed/);
  id = await prepare();
  state.admin = false;
  await assert.rejects(publisher.publish(id, project), /admin/);
  await assert.rejects(prepare(), /admin/);
  assert.equal(writes.length, 0);
  state.admin = true;
  await publisher.publish(await prepare(), project);
  assert.deepEqual(writes, [
    { path: "/repos/org/test", method: "DELETE", body: undefined },
  ]);
});
test("reject malformed targets, branch names, paths and extra fields", () => {
  for (const target of [
    "org/..",
    "./repo",
    "org/one/issues",
    "https://example.org",
    "user/a?x",
  ]) {
    assert.throws(() => z.object(actions.delete).parse({ project: target }));
  }
  for (const branch of ["--mirror", "../x", "a//b", "x.lock", "a/.b", "a:b"])
    assert.throws(() => z.object(actions.branch).parse({ project, branch }));
  assert.throws(() =>
    z
      .object(actions.label)
      .parse({ project, id: 1, label: "..", operation: "remove" }),
  );
  assert.throws(() =>
    z
      .strictObject(actions.push)
      .parse({ repo: "src", branch: "main", force: true }),
  );
});
test("GitHub transport accepts no-content deletes and empty workflow responses", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(options.method);
    assert.equal(options.redirect, "error");
    return options.method === "DELETE"
      ? new Response(null, { status: 204 })
      : new Response("", { status: 201 });
  });
  const remote = { provider: "github", project };
  for (const method of ["DELETE", "POST"])
    assert.deepEqual(await request(remote, "/test", {}, undefined, method), {});
  assert.deepEqual(calls, ["DELETE", "POST"]);
});
test("push transmits only the pinned branch to a local test remote and rejects changed HEAD", async (t) => {
  const cwd = join(root, "sample");
  const destination = join(root, "receiver.git");
  mkdirSync(cwd);
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-b", "fix/one");
  git("init", "--bare", "-b", "main", destination);
  git("remote", "add", "origin", "https://github.com/org/test.git");
  const commit = () =>
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    );
  commit();
  const initial = git("rev-parse", "HEAD");
  const { preview, publisher } = setup();
  const args = { repo: "sample", branch: "fix/one" };
  const first = await preview("push", args);
  commit();
  await assert.rejects(publisher.publish(first.confirmationId), /changed/);
  await assert.rejects(
    preview("push", { ...args, branch: "main" }),
    /Check out/,
  );
  const head = git("rev-parse", "HEAD");
  git("tag", "keep-local");
  // The shim rewrites only the expected destination, and forbids network transport.
  const bin = join(root, "bin");
  mkdirSync(bin);
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/bash
 export GIT_ALLOW_PROTOCOL=file
 args=()
 for arg in "$@"; do
   if [[ "$arg" == "https://github.com/org/test.git" ]]; then
     arg="${destination}"
   fi
   args+=("$arg")
 done
 exec "${real}" "\${args[@]}"
`,
    { mode: 0o755 },
  );
  const previous = process.env.PATH;
  process.env.PATH = bin + ":" + previous;
  t.after(() => {
    process.env.PATH = previous;
  });
  const push = async () =>
    publisher.publish((await preview("push", args)).confirmationId);
  await push();
  assert.equal(
    git("--git-dir=" + destination, "show-ref"),
    head + " refs/heads/fix/one",
  );
  git("reset", "--soft", initial);
  await assert.rejects(push(), /push failed/);
  assert.equal(
    git("--git-dir=" + destination, "show-ref"),
    head + " refs/heads/fix/one",
  );
});
