import { z } from "zod";
import { PublicError } from "./config.js";
import {
  integer,
  request,
  row,
  rows,
  text,
  type RequestFn,
  type Row,
} from "./http.js";
import { repository, preflight, repoName } from "./workspace.js";
import type { GitHubPlan } from "./publish.js";
import { pushCommit } from "./push.js";

const login = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/);
const name = z.string().regex(/^(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/);
export const projectName = z
  .string()
  .max(201)
  .refine((value) => {
    const [owner, repo, ...rest] = value.split("/");
    return (
      !rest.length &&
      login.safeParse(owner).success &&
      name.safeParse(repo).success
    );
  }, "Provide a GitHub owner/repository.")
  .describe("GitHub owner/repository, independent of local checkouts");
const label = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .regex(/^(?!\.{1,2}$)[^\x00-\x1f\x7f]+$/);
const branch = z
  .string()
  .max(200)
  .regex(
    /^(?!.*(?:\.\.|\/\.|\/\/|\.lock(?:\/|$)|\.\/))[\w][\w./-]*[\w-]$|^[\w]$/,
  );
const project = { project: projectName };
const issue = { ...project, id: z.number().int().positive() };
const pr = { ...issue, reviewedSha: z.string().regex(/^[a-f0-9]{40}$/) };
const op = z.enum(["add", "remove"]);
export const actions = {
  create: {
    name,
    description: z.string().max(350).optional(),
    private: z.boolean().default(true),
    autoInit: z.boolean().default(false),
  },
  fork: {
    ...project,
    name: name.optional(),
    defaultBranchOnly: z.boolean().default(false),
  },
  branch: {
    ...project,
    branch,
    from: branch
      .optional()
      .describe("Base branch, defaults to the project's default branch"),
  },
  push: {
    repo: z.string().regex(repoName).describe("Local checkout name"),
    branch: branch.describe(
      "Checked-out branch to push to the same branch on GitHub origin",
    ),
  },
  approve: { ...pr, body: z.string().trim().min(1).max(10000).optional() },
  merge: {
    ...pr,
    method: z.enum(["merge", "squash", "rebase"]).default("merge"),
  },
  label: { ...issue, operation: op, label },
  definition: {
    ...project,
    operation: z.enum(["create", "update", "delete"]),
    label,
    newName: label.optional(),
    color: z
      .string()
      .regex(/^[a-fA-F0-9]{6}$/)
      .optional(),
    description: z.string().max(100).optional(),
  },
  assignees: {
    ...issue,
    operation: op,
    assignees: z.array(login).min(1).max(10),
  },
  rerun: {
    ...project,
    runId: z.number().int().positive(),
    scope: z.enum(["failed", "all"]).default("failed"),
  },
  delete: project,
};
type Actions = typeof actions;
type Action = {
  [K in keyof Actions]: { action: K } & z.output<z.ZodObject<Actions[K]>>;
}[keyof Actions];
type Preview = GitHubPlan["preview"];
type Operation = {
  method: Preview["method"];
  path: string;
  body?: Row;
  details?: Row;
};
const account = { provider: "github", project: "" } as const;
type Page = { page: number; limit: number };
function pageOf(items: Row[], { page, limit }: Page) {
  return { items, nextPage: items.length === limit ? page + 1 : null };
}

export class GitHub {
  constructor(
    private send: RequestFn = request,
    private push = pushCommit,
  ) {}
  async repositories(p: Page & { ownedOnly: boolean }) {
    const data = rows(
      await this.send(account, "/user/repos", {
        page: p.page,
        per_page: p.limit,
        sort: "full_name",
        direction: "asc",
        affiliation: p.ownedOnly
          ? "owner"
          : "owner,collaborator,organization_member",
      }),
    );
    return pageOf(
      data.map((r) => ({
        project: r.full_name,
        id: r.id,
        private: r.private,
        archived: r.archived,
        fork: r.fork,
        defaultBranch: r.default_branch,
        permissions: r.permissions,
        url: r.html_url,
      })),
      p,
    );
  }
  async notifications(p: Page & { all: boolean; participating: boolean }) {
    const data = rows(
      await this.send(account, "/notifications", {
        page: p.page,
        per_page: p.limit,
        all: String(p.all),
        participating: String(p.participating),
      }),
    );
    return pageOf(
      data.map((n) => {
        const subject = row(n.subject);
        return {
          id: n.id,
          project: row(n.repository).full_name,
          type: subject.type,
          title: text(subject.title).slice(0, 500),
          url: subject.url,
          reason: n.reason,
          unread: n.unread,
          updated: n.updated_at,
        };
      }),
      p,
    );
  }
  private async read(path: string) {
    return row(await this.send(account, path));
  }
  async labels(p: Page & { project: string }) {
    const data = rows(
      await this.send(
        account,
        "/repos/" + projectName.parse(p.project) + "/labels",
        { page: p.page, per_page: p.limit },
      ),
    );
    return pageOf(
      data.map(({ name, color, description }) => ({
        name,
        color,
        description,
      })),
      p,
    );
  }
  private async describe(a: Action): Promise<Preview> {
    const user = await this.read("/user");
    const actor = login.parse(user.login);
    const identity = { actorId: integer(user.id) };
    if (a.action === "create") {
      return {
        provider: "github",
        actor,
        project: actor + "/" + a.name,
        method: "POST",
        path: "/user/repos",
        body: {
          name: a.name,
          description: a.description,
          private: a.private,
          auto_init: a.autoInit,
        },
        details: identity,
      };
    }
    const local = a.action === "push" ? await repository(a.repo) : undefined;
    if (local && local.origin.provider !== "github")
      throw new PublicError("Push requires a GitHub origin.");
    const target = projectName.parse(
      a.action === "push" ? local!.origin.project : a.project,
    );
    const root = "/repos/" + target;
    const metadata = await this.read(root);
    const project = projectName.parse(metadata.full_name);
    if (project.toLowerCase() !== target.toLowerCase())
      throw new PublicError(
        "Repository name changed. Verify the new destination.",
      );
    const repoId = integer(metadata.id);
    const plan = ({
      method,
      path,
      body = {},
      details = {},
    }: Operation): Preview => ({
      actor,
      provider: "github",
      project,
      method,
      path: root + path,
      body,
      details: { ...identity, repoId, private: metadata.private, ...details },
    });
    switch (a.action) {
      case "fork":
        return plan({
          method: "POST",
          path: "/forks",
          body: { name: a.name, default_branch_only: a.defaultBranchOnly },
          details: {
            destination: actor + "/" + (a.name ?? project.split("/")[1]),
          },
        });
      case "branch": {
        const from = a.from ?? text(metadata.default_branch);
        const base = await this.read(
          root + "/branches/" + encodeURIComponent(from),
        );
        const sha = text(row(base.commit).sha);
        return plan({
          method: "POST",
          path: "/git/refs",
          body: { ref: "refs/heads/" + a.branch, sha },
          details: { from },
        });
      }
      case "push": {
        if (local!.branch !== a.branch)
          throw new PublicError("Check out the named branch first.");
        const state = await preflight(local!);
        const ref = "refs/heads/" + a.branch;
        const matches = rows(
          await this.send(
            account,
            root +
              "/git/matching-refs/heads/" +
              a.branch.split("/").map(encodeURIComponent).join("/"),
          ),
        );
        const current = matches.find((m) => m.ref === ref);
        return plan({
          method: "GIT_PUSH",
          path: ref,
          body: { repo: a.repo, branch: a.branch, sha: state.head },
          details: {
            previousSha: current ? text(row(current.object).sha) : null,
            defaultBranch: metadata.default_branch,
            uncommittedEntriesExcluded: state.total,
            subject: state.recentCommitSubjects[0],
            force: false,
            warning:
              "All reachable history of the selected commit will be pushed to origin. Review the commits and any secrets first.",
          },
        });
      }
      case "approve":
      case "merge": {
        const path = "/pulls/" + a.id;
        const pr = await this.read(root + path);
        const head = row(pr.head),
          base = row(pr.base);
        if (
          pr.state !== "open" ||
          pr.draft !== false ||
          head.sha !== a.reviewedSha
        )
          throw new PublicError(
            "PR is closed, draft or has moved. Review the current head.",
          );
        const author = text(row(pr.user).login);
        const details = {
          author,
          base: text(base.ref),
          baseSha: text(base.sha),
          title: pr.title,
        };
        if (a.action === "approve") {
          if (author.toLowerCase() === actor.toLowerCase())
            throw new PublicError("You cannot approve your own PR.");
          return plan({
            method: "POST",
            path: path + "/reviews",
            body: { event: "APPROVE", commit_id: a.reviewedSha, body: a.body },
            details,
          });
        }
        return plan({
          method: "PUT",
          path: path + "/merge",
          body: { sha: a.reviewedSha, merge_method: a.method },
          details,
        });
      }
      case "definition": {
        const path = "/labels/" + encodeURIComponent(a.label);
        if (a.operation === "create") {
          if (a.newName !== undefined)
            throw new PublicError("Use label for the new label name.");
          return plan({
            method: "POST",
            path: "/labels",
            body: { name: a.label, color: a.color, description: a.description },
          });
        }
        const existing = await this.read(root + path);
        const details = {
          labelId: integer(existing.id),
          name: existing.name,
          color: existing.color,
          description: existing.description,
        };
        if (a.operation === "delete") {
          if (
            a.newName !== undefined ||
            a.color !== undefined ||
            a.description !== undefined
          )
            throw new PublicError(
              "Remove update fields before deleting a label.",
            );
          return plan({
            method: "DELETE",
            path,
            details: {
              ...details,
              warning:
                "Deletes this label across the entire repository, including all issues and pull requests.",
            },
          });
        }
        if (
          a.newName === undefined &&
          a.color === undefined &&
          a.description === undefined
        )
          throw new PublicError("Specify a new name, color or description.");
        return plan({
          method: "PATCH",
          path,
          body: {
            new_name: a.newName,
            color: a.color,
            description: a.description,
          },
          details,
        });
      }
      case "label":
      case "assignees": {
        const path = "/issues/" + a.id;
        const issue = await this.read(root + path);
        const details = {
          issueId: integer(issue.id),
          title: issue.title,
          kind: issue.pull_request ? "pull request" : "issue",
        };
        const method = a.operation === "add" ? "POST" : "DELETE";
        if (a.action === "label")
          return plan({
            method,
            path:
              path +
              "/labels" +
              (method === "DELETE" ? "/" + encodeURIComponent(a.label) : ""),
            body: method === "POST" ? { labels: [a.label] } : undefined,
            details,
          });
        return plan({
          method,
          path: path + "/assignees",
          body: { assignees: a.assignees },
          details,
        });
      }
      case "rerun": {
        const path = "/actions/runs/" + a.runId;
        const run = await this.read(root + path);
        if (
          run.status !== "completed" ||
          !["failure", "timed_out"].includes(String(run.conclusion))
        )
          throw new PublicError(
            "Choose a completed failed or timed-out Actions run.",
          );
        return plan({
          method: "POST",
          path: path + (a.scope === "failed" ? "/rerun-failed-jobs" : "/rerun"),
          details: {
            sha: text(run.head_sha),
            attempt: integer(run.run_attempt),
            workflow: run.name,
            scope: a.scope,
          },
        });
      }
      case "delete":
        if (row(metadata.permissions ?? {}).admin !== true)
          throw new PublicError("Repository deletion requires admin access.");
        return plan({
          method: "DELETE",
          path: "",
          details: {
            confirmTarget: project,
            warning:
              "Deletes the entire remote repository and its issues, pull requests and settings. Recovery may be impossible. Requires GitHub deletion permission.",
          },
        });
    }
  }
  async prepare(action: Action): Promise<GitHubPlan> {
    const a = structuredClone(action);
    const preview = await this.describe(a);
    const { project, path, method, body } = preview;
    return {
      preview,
      confirmTarget: a.action === "delete" ? project : undefined,
      execute: async () => {
        // Resolve the actor, numeric repository ID and relevant refs again.
        const current = await this.describe(a);
        if (JSON.stringify(current) !== JSON.stringify(preview))
          throw new PublicError(
            "The account, target or revision changed. Review a new preview.",
          );
        if (method === "GIT_PUSH") {
          await this.push(
            text(body.repo),
            project,
            text(body.branch),
            text(body.sha),
          );
          return {
            project,
            action: a.action,
            sha: body.sha,
            branch: body.branch,
          };
        }
        const response = await this.send(
          account,
          path,
          {},
          Object.keys(body).length ? body : undefined,
          method,
        );
        const result = { project, action: a.action };
        if (a.action === "label" || a.action === "assignees") {
          const labels = a.action === "label";
          const requested = labels ? [a.label] : a.assignees;
          const values = rows(labels ? response : row(response).assignees).map(
            (item) => text(labels ? item.name : item.login).toLowerCase(),
          );
          if (
            !requested.every(
              (value) =>
                values.includes(value.toLowerCase()) ===
                (a.operation === "add"),
            )
          )
            throw new PublicError(
              "GitHub did not apply all requested changes. Inspect the issue and permissions.",
            );
          return {
            ...result,
            number: a.id,
            operation: a.operation,
            values: requested,
          };
        }
        const data = row(response);
        if (a.action === "merge" && data.merged !== true)
          throw new PublicError("GitHub did not confirm the merge.");
        return {
          ...result,
          id: data.id,
          number: data.number,
          url: data.html_url,
          repository: data.full_name,
          sha: data.sha ?? (data.object ? row(data.object).sha : undefined),
          state: data.state,
          merged: data.merged,
          accepted: true,
        };
      },
    };
  }
}
