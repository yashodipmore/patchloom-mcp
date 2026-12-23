import { test } from "node:test";
import assert from "node:assert/strict";
import { Forge } from "../dist/forge.js";
import {
  Publisher,
  prepareChange,
  prepareReview,
  prepareComment,
  prepareIssue,
} from "../dist/publish.js";
import { parseRemote } from "../dist/workspace.js";

const github = { provider: "github", project: "org/tool" };
const sha = "a".repeat(40);
test("long patches can be reconstructed and unavailable diffs are marked", async () => {
  const patch = "x".repeat(4500) + "tail";
  const forge = new Forge(github, async (_, path) =>
    path.endsWith("/files")
      ? [{ filename: "file", patch }, { filename: "binary" }]
      : { number: 4, head: { sha }, base: { ref: "dev" } },
  );
  const page = { page: 1, limit: 5 };
  const first = await forge.review(4, page);
  const rest = await forge.review(4, page, first.items[0].nextPatchOffset);
  assert.equal(first.items[0].patch + rest.items[0].patch, patch);
  assert.equal(rest.items[0].nextPatchOffset, null);
  assert.equal(first.items[1].incomplete, true);
});
test("parse standard fork locations and reject untrusted paths", () => {
  assert.deepEqual(parseRemote("git@github.com:org/tool.git"), github);
  assert.deepEqual(parseRemote("https://gitlab.com/a/b/c.git"), {
    provider: "gitlab",
    project: "a/b/c",
  });
  for (const remote of [
    "git@github.com:org/..",
    "https://token@github.com/org/tool",
    "git@github.com.invalid:org/tool",
    "file:///a/b",
  ])
    assert.throws(() => parseRemote(remote));
});

test("preview disabled by default, single submission under concurrent confirmation", async () => {
  const calls = [];
  const forge = new Forge(github, async (...args) => {
    calls.push(args);
    return { id: 123, number: 8 };
  });
  const plan = prepareIssue(forge, "Bug", "Steps");
  const locked = new Publisher(false);
  assert.equal(locked.preview(plan).confirmationId, undefined);
  await assert.rejects(locked.publish("123"), /disabled/);
  const publisher = new Publisher(true);
  const { confirmationId } = publisher.preview(plan);
  assert.equal(calls.length, 0);
  const results = await Promise.allSettled([
    publisher.publish(confirmationId),
    publisher.publish(confirmationId),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.deepEqual(calls, [
    [github, "/repos/org/tool/issues", {}, { title: "Bug", body: "Steps" }],
  ]);
});

test("expired confirmations cannot create comments", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const publisher = new Publisher(true);
  const { confirmationId } = publisher.preview(
    prepareComment(
      new Forge(github, async () => assert.fail()),
      "change",
      7,
      "test",
    ),
  );
  t.mock.timers.tick(300001);
  await assert.rejects(publisher.publish(confirmationId), /expired/);
});

test("GitHub PR from fork uses actual target default, rejects stale source and default branch", async () => {
  let current = sha;
  const send = async (remote, path, query, body) => {
    assert.equal(body, undefined);
    if (path.endsWith("/branches/fix%2Ftypo"))
      return { commit: { sha: current } };
    if (remote.project === "me/tool") return { id: 2, default_branch: "main" };
    return { id: 1, default_branch: "dev" };
  };
  const source = new Forge({ ...github, project: "me/tool" }, send);
  const target = new Forge(github, send);
  await assert.rejects(
    prepareChange(source, target, "Fix", "Tests", "main"),
    /feature/,
  );
  const plan = await prepareChange(source, target, "Fix", "Tests", "fix/typo");
  assert.equal(plan.forge, target);
  assert.deepEqual(plan.body, {
    head: "me:fix/typo",
    base: "dev",
    title: "Fix",
    body: "Tests",
    draft: true,
  });
  const publisher = new Publisher(true);
  const { confirmationId } = publisher.preview(plan);
  current = "b".repeat(40);
  await assert.rejects(publisher.publish(confirmationId), /changed/);
});

test("GitHub review is pinned and feedback only", async () => {
  const forge = new Forge(github, async () => ({
    number: 12,
    head: { sha },
    base: { ref: "main" },
  }));
  await assert.rejects(prepareReview(forge, 12, "Review", "old"), /moved/);
  const plan = await prepareReview(forge, 12, "Review", sha);
  assert.equal(plan.path, "/pulls/12/reviews");
  assert.deepEqual(plan.body, {
    event: "COMMENT",
    commit_id: sha,
    body: "Review",
  });
});

test("GitLab fork MR creation goes to source with numeric target and scoped IID routes", async () => {
  const calls = [];
  const send = async (remote, path, query, body) => {
    if (body) {
      calls.push({ path, body });
      return { id: 120, iid: 4 };
    }
    if (path.includes("/branches/")) return { commit: { id: sha } };
    if (path.endsWith("/merge_requests/4")) return { iid: 4, sha };
    return { id: remote.project === "me/tool" ? 2 : 1, default_branch: "main" };
  };
  const source = new Forge({ provider: "gitlab", project: "me/tool" }, send);
  const target = new Forge(
    { provider: "gitlab", project: "org/group/tool" },
    send,
  );
  const publisher = new Publisher(true);
  const plan = await prepareChange(source, target, "Fix", "Tests", "fix/typo");
  await publisher.publish(publisher.preview(plan).confirmationId);
  assert.deepEqual(calls, [
    {
      path: "/projects/me%2Ftool/merge_requests",
      body: {
        title: "Draft: Fix",
        description: "Tests",
        source_branch: "fix/typo",
        target_branch: "main",
        target_project_id: 1,
      },
    },
  ]);
  const review = await prepareReview(target, 4, "Feedback", sha);
  await publisher.publish(publisher.preview(review).confirmationId);
  assert.equal(
    calls[1].path,
    "/projects/org%2Fgroup%2Ftool/merge_requests/4/notes",
  );
  assert.equal(prepareIssue(target, "Test", "Body").body.description, "Body");
});

test("CI failures expose failed steps, GitLab failure reasons and pagination", async () => {
  const forge = new Forge(github, async (_, path, query) =>
    path.endsWith("/jobs")
      ? {
          jobs: [
            {
              id: 9,
              name: "test",
              steps: [
                { name: "setup", conclusion: "success" },
                { name: "unit", conclusion: "failure" },
              ],
              status: "completed",
              conclusion: "failure",
              page: query.page,
            },
          ],
        }
      : { id: 23 },
  );
  const result = await forge.jobs(23, { page: 1, limit: 1 });
  assert.equal(result.nextPage, 2);
  assert.deepEqual(
    result.items[0].failedSteps.map((step) => step.name),
    ["unit"],
  );
  const gitlab = new Forge(
    { provider: "gitlab", project: "group/repo" },
    async (_, path) =>
      path.endsWith("/jobs")
        ? [{ id: 4, failure_reason: "script_failure", allow_failure: true }]
        : { id: 7 },
  );
  const { items } = await gitlab.jobs(7, { page: 1, limit: 10 });
  assert.equal(items[0].reason, "script_failure");
  assert.equal(items[0].allowedFailure, true);
});
