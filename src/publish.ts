import { randomUUID } from "node:crypto";
import { PublicError, writable } from "./config.js";
import { Forge, type Kind } from "./forge.js";
import { row, type Row } from "./http.js";

type Guard = { sha: string; read: () => Promise<string> };
type Plan = {
  forge: Forge;
  path: string;
  body: Row;
  guard?: Guard;
  target?: string;
};
export type GitHubPlan = {
  preview: {
    provider: "github";
    project: string;
    method: "POST" | "PUT" | "DELETE" | "PATCH" | "GIT_PUSH";
    path: string;
    body: Row;
    actor: string;
    details: Row;
  };
  confirmTarget?: string;
  execute: () => Promise<Row>;
};
type Pending = { plan: Plan | GitHubPlan; expires: number };

export async function prepareChange(
  source: Forge,
  target: Forge,
  title: string,
  body: string,
  branch: string,
  base?: string,
  draft = true,
): Promise<Plan> {
  if (source.github !== target.github)
    throw new PublicError(
      "A change requires the same provider on both remotes.",
    );
  const [project, origin] = await Promise.all([
    target.project(),
    source.project(),
  ]);
  const destination = base ?? project.defaultBranch;
  if (branch === origin.defaultBranch)
    throw new PublicError("Push a feature branch before opening a change.");
  const read = () => source.branchSha(branch);
  const guard = { sha: await read(), read };
  const path = target.route("change");
  if (target.github) {
    const [owner = "", repo = ""] = source.remote.project.split("/");
    const targetOwner = target.remote.project.split("/")[0] ?? "";
    const sameOwner = owner.toLowerCase() === targetOwner.toLowerCase();
    return {
      forge: target,
      path,
      guard,
      body: {
        title,
        body,
        base: destination,
        head: owner + ":" + branch,
        draft,
        ...(sameOwner && origin.id !== project.id ? { head_repo: repo } : {}),
      },
    };
  }
  return {
    forge: source,
    path,
    guard,
    target: target.remote.project,
    body: {
      title: draft && !/^Draft:/i.test(title) ? "Draft: " + title : title,
      description: body,
      source_branch: branch,
      target_branch: destination,
      target_project_id: project.id,
    },
  };
}

export function prepareIssue(forge: Forge, title: string, body: string): Plan {
  return {
    forge,
    path: "/issues",
    body: { title, [forge.github ? "body" : "description"]: body },
  };
}

export function prepareComment(
  forge: Forge,
  kind: Kind,
  id: number,
  body: string,
): Plan {
  const path = forge.github
    ? "/issues/" + id + "/comments"
    : forge.route(kind) + "/" + id + "/notes";
  return { forge, path, body: { body } };
}

export async function prepareReview(
  forge: Forge,
  id: number,
  body: string,
  reviewedSha: string,
): Promise<Plan> {
  async function read() {
    const change = await forge.details("change", id);
    if (!("sha" in change)) throw new PublicError("Missing review commit.");
    return change.sha;
  }
  const sha = await read();
  if (sha !== reviewedSha)
    throw new PublicError(
      "The change has moved. Review its latest diff first.",
    );
  const guard = { sha, read };
  if (!forge.github)
    return { ...prepareComment(forge, "change", id, body), guard };
  return {
    forge,
    path: "/pulls/" + id + "/reviews",
    body: { event: "COMMENT", commit_id: sha, body },
    guard,
  };
}

export class Publisher {
  private pending = new Map<string, Pending>();
  constructor(private enabled = writable) {}
  preview(plan: Plan | GitHubPlan) {
    const preview =
      "execute" in plan
        ? structuredClone(plan.preview)
        : {
            provider: plan.forge.remote.provider,
            project: plan.forge.remote.project,
            target: plan.target,
            method: "POST",
            path: plan.path,
            body: structuredClone(plan.body),
            expectedSha: plan.guard?.sha,
          };
    if (!this.enabled) return { preview, publishing: "disabled" as const };
    for (const [key, value] of this.pending)
      if (value.expires <= Date.now()) this.pending.delete(key);
    if (this.pending.size >= 50)
      throw new PublicError("Too many pending previews. Wait for expiry.");
    const confirmationId = randomUUID();
    const expires = Date.now() + 300000;
    this.pending.set(confirmationId, { plan, expires });
    return {
      preview,
      publishing: "awaiting approval" as const,
      confirmationId,
      expiresAt: new Date(expires).toISOString(),
    };
  }
  async publish(id: string, confirmTarget?: string) {
    if (!this.enabled)
      throw new PublicError(
        "Publishing disabled. Enable PATCHLOOM_WRITES and restart.",
      );
    const item = this.pending.get(id);
    this.pending.delete(id);
    if (!item || item.expires <= Date.now())
      throw new PublicError("Unknown, expired or consumed preview.");
    const { plan } = item;
    if ("execute" in plan) {
      if (plan.confirmTarget !== confirmTarget)
        throw new PublicError(
          "Repository confirmation mismatch. Preview the action again.",
        );
      return plan.execute();
    }
    if (confirmTarget !== undefined)
      throw new PublicError("Unexpected repository confirmation.");
    const { forge, path, body, guard } = plan;
    if (guard && (await guard.read()) !== guard.sha)
      throw new PublicError(
        "Commit changed since preview. Review the latest version.",
      );
    const created = row(
      await forge.send(forge.remote, forge.root + path, {}, body),
    );
    return {
      project: forge.remote.project,
      action: path.split("/").at(-1),
      id: created.id,
      number: created.number ?? created.iid,
      url: created.html_url ?? created.web_url,
    };
  }
}
