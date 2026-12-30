import { diagnose } from "./triage.js";
import { PublicError } from "./config.js";
import {
  integer,
  prefix,
  request,
  row,
  rows,
  text,
  type RequestFn,
  type Row,
} from "./http.js";
import type { Remote } from "./workspace.js";

export type Kind = "issue" | "change";
export type Page = { page: number; limit: number };
const excerpt = (value: unknown, max = 6000) =>
  typeof value === "string" && value.length > max
    ? value.slice(0, max) + "… [truncated]"
    : value;
const author = (value: unknown) =>
  value ? (row(value).login ?? row(value).username) : null;
const url = (item: Row) => item.html_url ?? item.web_url;
const number = (item: Row) => integer(item.number ?? item.iid);
function summary(item: Row) {
  return {
    number: number(item),
    title: item.title,
    state: item.state,
    author: author(item.user ?? item.author),
    assigned: rows(item.assignees ?? []).map(author),
    upvotes:
      item.upvotes ?? (item.reactions ? row(item.reactions)["+1"] : undefined),
    labels: ((item.labels as unknown[]) ?? []).map((label) =>
      typeof label === "string" ? label : row(label).name,
    ),
    draft: item.draft,
    updated: item.updated_at,
    url: url(item),
  };
}
function pagination({ page, limit }: Page) {
  return { page, per_page: limit };
}
function paged(items: Row[], page: Page) {
  return {
    items,
    nextPage: items.length === page.limit ? page.page + 1 : null,
  };
}
function pipeline(item: Row) {
  return {
    id: item.id,
    workflow: item.name,
    ref: item.head_branch ?? item.ref,
    sha: item.head_sha ?? item.sha,
    status: item.status,
    result: item.conclusion ?? item.status,
    url: url(item),
  };
}
export class Forge {
  readonly github: boolean;
  readonly root: string;
  constructor(
    readonly remote: Remote,
    readonly send: RequestFn = request,
  ) {
    this.github = remote.provider === "github";
    this.root = prefix(remote);
  }
  async project() {
    const data = row(await this.send(this.remote, this.root));
    return {
      id: integer(data.id),
      defaultBranch: text(data.default_branch),
      url: url(data),
    };
  }
  async branchSha(branch: string) {
    const path = this.github ? "/branches/" : "/repository/branches/";
    const data = row(
      await this.send(
        this.remote,
        this.root + path + encodeURIComponent(branch),
      ),
    );
    const commit = row(data.commit);
    return text(this.github ? commit.sha : commit.id);
  }
  route(kind: Kind) {
    if (kind === "issue") return "/issues";
    return this.github ? "/pulls" : "/merge_requests";
  }
  async list(kind: Kind, page: Page, search?: string, label?: string) {
    let items: Row[];
    if (this.github) {
      const query = [
        "repo:" + this.remote.project,
        "is:open",
        kind === "issue" ? "is:issue" : "is:pr",
      ];
      if (search) query.push('"' + search + '"');
      if (label) query.push('label:"' + label + '"');
      const data = row(
        await this.send(this.remote, "/search/issues", {
          q: query.join(" "),
          sort: "updated",
          order: "desc",
          ...pagination(page),
        }),
      );
      items = rows(data.items);
      return {
        ...paged(items.map(summary), page),
        total: data.total_count,
        incomplete: data.incomplete_results,
      };
    }
    const params = {
      state: "opened",
      scope: "all",
      ...pagination(page),
      ...(search ? { search } : {}),
      ...(label ? { labels: label } : {}),
    };
    items = rows(
      await this.send(this.remote, this.root + this.route(kind), params),
    );
    return paged(items.map(summary), page);
  }
  async details(kind: Kind, id: number) {
    const data = row(
      await this.send(this.remote, this.root + this.route(kind) + "/" + id),
    );
    if (kind === "issue" && data.pull_request)
      throw new PublicError("Use change_review for a pull request.");
    const base = {
      ...summary(data),
      body: excerpt(data.body ?? data.description, 10000),
    };
    if (kind === "issue") return base;
    const head = this.github ? row(data.head) : data;
    return {
      ...base,
      sha: text(this.github ? head.sha : data.sha),
      source: this.github ? head.label : data.source_branch,
      target: this.github ? row(data.base).ref : data.target_branch,
      mergeStatus: data.mergeable_state ?? data.detailed_merge_status,
      changedFiles: data.changed_files ?? data.changes_count,
    };
  }
  async discussion(
    kind: Kind,
    id: number,
    page: Page,
    channel: "conversation" | "inline" | "reviews",
  ) {
    let path = this.route(kind) + "/" + id + "/notes";
    if (channel !== "conversation" && (!this.github || kind === "issue"))
      throw new PublicError("Use conversation for GitLab notes or issues.");
    if (this.github) {
      path =
        channel === "conversation"
          ? "/issues/" + id + "/comments"
          : "/pulls/" +
            id +
            "/" +
            (channel === "reviews" ? "reviews" : "comments");
    }
    const comments = rows(
      await this.send(this.remote, this.root + path, pagination(page)),
    );
    return paged(
      comments.map((comment) => ({
        author: author(comment.user ?? comment.author),
        body: excerpt(comment.body, 1800),
        created: comment.created_at ?? comment.submitted_at,
        state: comment.state,
        path: comment.path,
        line: comment.line,
        position: comment.position,
        url: url(comment),
      })),
      page,
    );
  }
  async review(id: number, page: Page, patchOffset = 0) {
    const change = await this.details("change", id);
    const path =
      this.root +
      this.route("change") +
      "/" +
      id +
      (this.github ? "/files" : "/diffs");
    const files = rows(await this.send(this.remote, path, pagination(page)));
    const patches = files.map((file) => {
      const patch = text(file.patch ?? file.diff ?? "");
      const end = patchOffset + 4500;
      return {
        path: file.filename ?? file.new_path,
        previous: file.previous_filename ?? file.old_path,
        status: file.status,
        added: file.additions,
        removed: file.deletions,
        patch: patch.slice(patchOffset, end),
        nextPatchOffset: patch.length > end ? end : null,
        incomplete: !patch || !!file.collapsed || !!file.too_large,
      };
    });
    return { change, ...paged(patches, page) };
  }
  async runs(page: Page, sha?: string) {
    const query = {
      ...pagination(page),
      ...(sha ? { [this.github ? "head_sha" : "sha"]: sha } : {}),
    };
    const data = await this.send(
      this.remote,
      this.root + (this.github ? "/actions/runs" : "/pipelines"),
      query,
    );
    return paged(
      rows(this.github ? row(data).workflow_runs : data).map(pipeline),
      page,
    );
  }
  async jobs(id: number, page: Page) {
    const path =
      this.root + (this.github ? "/actions/runs/" : "/pipelines/") + id;
    const [run, data] = await Promise.all([
      this.send(this.remote, path),
      this.send(this.remote, path + "/jobs", pagination(page)),
    ]);
    const jobs = rows(this.github ? row(data).jobs : data).map((job) => ({
      id: job.id,
      name: job.name,
      stage: job.stage,
      status: job.status,
      result: job.conclusion ?? job.status,
      reason: job.failure_reason,
      allowedFailure: job.allow_failure,
      url: url(job),
      failedSteps: rows(job.steps ?? [])
        .filter((step) =>
          ["failure", "timed_out", "cancelled"].includes(
            String(step.conclusion),
          ),
        )
        .map((step) => ({
          name: step.name,
          number: step.number,
          result: step.conclusion,
        })),
    }));
    const info = pipeline(row(run));
    return {
      run: info,
      diagnosis: diagnose(info),
      ...paged(
        jobs.map((job) => ({ ...job, diagnosis: diagnose(job) })),
        page,
      ),
    };
  }
}
