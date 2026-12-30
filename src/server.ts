import { dashboard } from "./dashboard.js";
import { duplicates } from "./triage.js";
import { reviewerSuggestions } from "./owners.js";
import {
  baseInput,
  branchImpact,
  impactOutput,
  impactPaths,
} from "./impact.js";
import { history, recordEvent } from "./history.js";
import { validateRegression } from "./regression.js";
import {
  McpServer,
  inputRequired,
  type InputRequests,
} from "@modelcontextprotocol/server";
import { enabledTools } from "./access.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { PublicError, writable } from "./config.js";
import { Forge } from "./forge.js";
import { GitHub, actions, projectName } from "./github.js";
import {
  guides,
  inventory,
  patterns,
  preflight,
  repoName,
  repository,
} from "./workspace.js";
import {
  prepareChange,
  prepareComment,
  prepareIssue,
  prepareReview,
  Publisher,
} from "./publish.js";
import { instructions, registerPlaybook } from "./playbook.js";
import {
  type Analyst,
  clientAnalyst,
  missionInput,
  orchestrate,
} from "./orchestrator.js";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const writesEnabled = writable && enabledTools.has("publish");
const publisher = new Publisher(writesEnabled);
export function makeServer() {
  const server = new McpServer(
    { name: "patchloom-mcp", version },
    { instructions },
  );

  const github = new GitHub();
  registerPlaybook(server);

  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (
      args: z.output<z.ZodObject<S>>,
      analyst: Analyst | undefined,
    ) => Promise<Record<string, unknown>>,
    output: z.ZodRawShape = {},
  ) {
    if (!enabledTools.has(name)) return;
    const write = name === "publish";
    const inputSchema = z.strictObject(shape);
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        outputSchema: z.looseObject(output),
        annotations: {
          readOnlyHint: !write,
          destructiveHint: write,
          idempotentHint: !write && !name.endsWith("_preview"),
          openWorldHint: ![
            "workspace_list",
            "project_guides",
            "project_patterns",
            "local_preflight",
            "branch_impact",
            "reviewer_suggestions",
          ].includes(name),
        },
      },
      async (args: unknown, extra) => {
        try {
          const requests: InputRequests = {};
          const parsed = inputSchema.parse(args);
          const analyst =
            name === "orchestrate" || name === "solve_issue"
              ? clientAnalyst(server, extra, requests)
              : undefined;
          const data = await run(parsed, analyst);
          if (Object.keys(requests).length)
            return inputRequired({ inputRequests: requests });
          if (Array.isArray(data.handoffs))
            data.handoffs = data.handoffs.filter((h) =>
              enabledTools.has(h.tool),
            );
          try {
            await recordEvent(name, parsed, data);
          } catch {
            data.historyWarning = "Could not record local history.";
          }
          const serialized = JSON.stringify(data);
          if (serialized.length > 95000)
            throw new PublicError("Output too long. Reduce the page limit.");
          return {
            content: [{ type: "text" as const, text: serialized }],
            structuredContent: data,
          };
        } catch (error) {
          const message =
            error instanceof PublicError
              ? error.message
              : "Unexpected data format or local error.";
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text:
                  message +
                  (write ? " Check the provider before retrying." : ""),
              },
            ],
          };
        }
      },
    );
  }
  const repo = z
    .string()
    .regex(repoName)
    .describe("Checkout name from workspace_list");
  const id = z.number().int().positive();
  const sha = z.string().regex(/^[a-f0-9]{40}$/);
  const page = { page: id.max(100).default(1), limit: id.max(15).default(8) };
  const kind = z.enum(["issue", "change"]);
  const branch = z
    .string()
    .max(200)
    .regex(/^(?!.*(?:\.\.|\/\/|\.lock(?:\/|$)))[\w][\w./-]*[\w-]$|^[\w]$/);
  const title = z.string().trim().min(1).max(200);
  const body = z.string().trim().min(1).max(20000);
  const filter = z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^"\\\r\n]+$/)
    .optional();
  const list = {
    repo,
    ...page,
    search: filter.describe("Literal search phrase"),
    label: filter.describe("Exact label, e.g. good first issue"),
  };
  const remote = z
    .enum(["origin", "upstream"])
    .optional()
    .describe("Defaults to upstream when configured, otherwise origin");
  const items = {
    items: z.array(z.record(z.string(), z.unknown())),
    nextPage: id.nullable(),
  };
  const planned = {
    preview: z
      .object({
        provider: z.string(),
        project: z.string(),
        method: z.enum(["POST", "PUT", "PATCH", "DELETE", "GIT_PUSH"]),
        path: z.string(),
        body: z.record(z.string(), z.unknown()),
      })
      .passthrough(),
    publishing: z.string(),
    confirmationId: z.string().optional(),
    expiresAt: z.string().optional(),
  };

  async function forge(name: string, selected?: "origin" | "upstream") {
    const project = await repository(name);
    if (selected === "upstream" && !project.upstream)
      throw new PublicError("No upstream remote configured.");
    return new Forge(
      selected === "origin"
        ? project.origin
        : (project.upstream ?? project.origin),
    );
  }
  tool(
    "orchestrate",
    "Coordinate specialist agents for one repository. Discover unassigned issues, plan an issue fix by id, review a PR/MR by id, or prepare a local change. Inspect reports and warnings, then follow handoffs. Read-only.",
    missionInput,
    async (args, analyst) => orchestrate(args, analyst),
    {
      mission: missionInput.mission,
      repo,
      project: z.string(),
      recommendation: z.string(),
      blockers: z.array(z.string()),
      reports: z.array(
        z.object({
          role: z.string(),
          evidence: z.record(z.string(), z.unknown()).optional(),
          error: z.string().optional(),
          analysis: z.string().optional(),
          analysisError: z.string().optional(),
        }),
      ),
      warnings: z.array(z.string()),
      actions: z.array(z.string()),
      handoffs: z.array(
        z.object({
          tool: z.string(),
          arguments: z.record(z.string(), z.unknown()),
        }),
      ),
    },
  );
  tool(
    "contribution_history",
    "Read stored workflow, validation and publication events for this workspace.",
    {
      project: z.string().min(1).optional(),
      limit: id.max(100).default(20),
      before: id.optional(),
    },
    (a) => history(a.project, a.limit, a.before),
    { items: items.items, nextBefore: id.nullable() },
  );
  tool(
    "validate_regression",
    "Compare one named CI job across two run IDs and exact commit SHAs.",
    {
      repo,
      remote,
      beforeRun: id,
      afterRun: id,
      beforeSha: sha,
      afterSha: sha,
      job: title,
    },
    async (a) => validateRegression(await forge(a.repo, a.remote), a),
    { project: z.string(), verdict: z.string(), job: z.string(), sha },
  );
  tool(
    "solve_issue",
    "With consent, request a proposed patch and regression test from the client model using an issue, local rules and user-supplied source excerpts.",
    {
      repo,
      id,
      directory: missionInput.directory,
      source: z
        .string()
        .trim()
        .min(1)
        .max(16000)
        .describe("Relevant paths and code, with secrets removed"),
      modelAssistance: z.literal(true),
    },
    async (a, analyst) => {
      if (!analyst)
        throw new PublicError(
          "Use a client with MCP sampling enabled and approve the model request.",
        );
      const plan = await orchestrate({
        repo: a.repo,
        id: a.id,
        directory: a.directory,
        mission: "plan",
        modelAssistance: false,
      });
      if (!plan.reports.find((r) => r.role === "triage")?.evidence)
        throw new PublicError(
          "Issue unavailable. Check the issue number and access.",
        );
      const proposal = await analyst(
        "solver",
        JSON.stringify({
          issue: a.id,
          project: plan.project,
          source: a.source,
          blockers: plan.blockers,
          warnings: plan.warnings,
          evidence: plan.reports.map((r) => ({
            role: r.role,
            text: JSON.stringify(r.evidence ?? {}).slice(0, 4000),
          })),
        }),
      );
      return {
        project: plan.project,
        issue: a.id,
        proposal,
        blockers: plan.blockers,
        warnings: plan.warnings,
        validation:
          "Proposed only. Run the regression test before and after the change.",
      };
    },
    {
      project: z.string(),
      issue: id,
      proposal: z.string(),
      blockers: z.array(z.string()),
      warnings: z.array(z.string()),
    },
  );
  tool(
    "workspace_list",
    "Discover fork mappings, current branches and publishing mode.",
    {},
    async () => ({ ...(await inventory()), writesEnabled }),
    {
      projects: z.array(
        z.object({ name: repo, branch: z.string() }).passthrough(),
      ),
      skipped: z.array(z.string()),
      writesEnabled: z.boolean(),
    },
  );
  tool(
    "project_guides",
    "List tracked contribution rules, issue forms, templates and AGENTS.md at HEAD. Pass a listed path to read, then offset to continue.",
    {
      repo,
      path: z.string().max(500).optional(),
      offset: z.number().int().min(0).max(1048576).default(0),
    },
    async (a) => guides(await repository(a.repo), a.path, a.offset),
    {
      sha: z.string(),
      files: z
        .array(z.object({ path: z.string(), size: z.number() }))
        .optional(),
      text: z.string().optional(),
      nextOffset: z.number().nullable().optional(),
    },
  );
  tool(
    "local_preflight",
    "Inspect local tracking, changed paths, default branch risk and recent commit style.",
    { repo },
    async (a) => preflight(await repository(a.repo)),
    {
      clean: z.boolean(),
      head: z.string(),
      changes: z.array(z.string()),
      total: z.number(),
    },
  );
  const comparison = {
    repo,
    base: baseInput,
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(50).default(25),
  };
  tool(
    "reviewer_suggestions",
    "Suggest reviewers from the local target branch CODEOWNERS for committed paths. Check skippedLines, provider permissions and each page. Advisory only, never requests reviews.",
    comparison,
    async (a) =>
      reviewerSuggestions(await repository(a.repo), a.base, a.offset, a.limit),
    {
      base: z.string(),
      baseSha: z.string(),
      head: z.string(),
      source: z.string(),
      total: z.number(),
      nextOffset: z.number().nullable(),
      reviewers: z.array(z.string()),
      skippedLines: z.array(id),
      matches: z.array(
        z.object({
          path: z.string(),
          rules: z.array(
            z.object({
              line: id,
              section: z.string(),
              owners: z.array(z.string()),
            }),
          ),
        }),
      ),
    },
  );
  tool(
    "branch_impact",
    "Compare committed HEAD with a local target's merge base before a PR/MR. Returns full totals, paged paths, applicable AGENTS.md and nearby test examples for this page. No fetch or working tree edits. Check both SHAs across pages.",
    comparison,
    async (a) => {
      const project = await repository(a.repo);
      const impact = await branchImpact(project, a.base, a.offset, a.limit);
      if (!impact.files.length)
        return { ...impact, ancestorRules: [], testExamples: [] };
      const { sha, ancestorRules, testExamples } = await patterns(
        project,
        "",
        impactPaths(impact),
      );
      if (sha !== impact.head)
        throw new PublicError(
          "HEAD changed during collection. Retry the comparison.",
        );
      return { ...impact, ancestorRules, testExamples };
    },
    {
      ...impactOutput,
      ancestorRules: z.array(z.string()),
      testExamples: z.array(z.string()),
    },
  );
  tool(
    "project_patterns",
    "Locate applicable agent instructions, build and lint configs, CI workflows and example test paths. Scope to a package directory in a monorepo.",
    { repo, directory: z.string().max(300).default("") },
    async (a) => patterns(await repository(a.repo), a.directory),
    {
      sha: z.string(),
      testExamples: z.array(z.string()),
      configFiles: z.array(z.string()),
      ancestorRules: z.array(z.string()),
    },
  );
  tool(
    "duplicate_check",
    "Rank similar open issues and PRs/MRs by title on one page of each feed. Optional issue number excludes itself. Inspect nextPage and incomplete. Matches are leads only.",
    {
      repo,
      title,
      issue: id.optional(),
      search: filter.describe(
        "Optional phrase sent to the provider to narrow both feeds. Title matching happens locally.",
      ),
      page: page.page,
      limit: id.max(30).default(15),
    },
    async (a) => duplicates(await forge(a.repo), a.title, a.issue, a, a.search),
    {
      ...items,
      items: z.array(
        z.object({
          kind: z.enum(["issue", "change"]),
          number: id,
          title: z.string(),
          url: z.string().optional(),
          score: z.number().min(0).max(1),
          shared: z.array(z.string()),
          exact: z.boolean(),
        }),
      ),
      examined: z.number(),
      incomplete: z.boolean(),
    },
  );
  tool(
    "contribution_dashboard",
    "Sample 15 open issues and changes per project. Default workspace scope matches upstream projects. Organization scope lists accessible GitHub org or GitLab group repositories including subgroups without a checkout. Up to two feed calls per project. Follow nextPage.",
    {
      provider: z.enum(["github", "gitlab"]),
      namespace: z
        .string()
        .max(200)
        .regex(/^[\w][\w.-]*(?:\/[\w][\w.-]*)*$/),
      scope: z.enum(["workspace", "organization"]).default("workspace"),
      page: page.page,
      limit: id.max(5).default(3),
    },
    async (a) => dashboard(a),
    {
      provider: z.string(),
      namespace: z.string(),
      scope: z.string(),
      ...items,
    },
  );
  tool(
    "issue_search",
    "Search open issues, optionally narrowing by label or phrase.",
    list,
    async (a) => (await forge(a.repo)).list("issue", a, a.search, a.label),
    items,
  );
  tool(
    "issue_get",
    "Read an issue, including body and assignment.",
    { repo, id },
    async (a) => (await forge(a.repo)).details("issue", a.id),
    { number: id, title: z.string() },
  );
  tool(
    "change_search",
    "Search open pull requests or merge requests for existing work.",
    list,
    async (a) => (await forge(a.repo)).list("change", a, a.search, a.label),
    items,
  );
  tool(
    "change_review",
    "Read PR/MR metadata, head SHA and patches. Follow nextPatchOffset on the same page, then nextPage with offset zero. An incomplete patch needs local inspection.",
    {
      repo,
      id,
      ...page,
      patchOffset: z.number().int().min(0).max(8388608).default(0),
    },
    async (a) => (await forge(a.repo)).review(a.id, a, a.patchOffset),
    {
      ...items,
      change: z.object({ number: id, sha: z.string() }).passthrough(),
    },
  );
  tool(
    "discussion",
    "Read issue or change discussion. GitHub PRs also support inline comments and review summaries.",
    {
      repo,
      id,
      kind,
      ...page,
      channel: z
        .enum(["conversation", "inline", "reviews"])
        .default("conversation"),
    },
    async (a) => (await forge(a.repo)).discussion(a.kind, a.id, a, a.channel),
    items,
  );
  tool(
    "pipeline_list",
    "List Actions runs or GitLab pipelines, optionally filtering by full commit SHA.",
    { repo, remote, ...page, sha: sha.optional() },
    async (a) => (await forge(a.repo, a.remote)).runs(a, a.sha),
    items,
  );
  tool(
    "pipeline_review",
    "Inspect an Actions run or GitLab pipeline by run ID. Return job results, links, failed steps and diagnostic next checks. Inspect allowedFailure and logs before attributing a cause.",
    { repo, remote, id, ...page },
    async (a) => (await forge(a.repo, a.remote)).jobs(a.id, a),
    {
      ...items,
      run: z.record(z.string(), z.unknown()),
      diagnosis: z
        .object({ category: z.string(), next: z.string() })
        .optional(),
    },
  );
  tool(
    "issue_preview",
    "Prepare an upstream issue using the repository template. Returns a preview only.",
    { repo, title, body },
    async (a) =>
      publisher.preview(prepareIssue(await forge(a.repo), a.title, a.body)),
    planned,
  );
  tool(
    "change_preview",
    "Prepare a PR or MR from an existing pushed origin feature branch. Base defaults to upstream's default branch.",
    {
      repo,
      title,
      body,
      branch,
      base: branch.optional(),
      draft: z.boolean().default(true),
    },
    async (a) => {
      const project = await repository(a.repo);
      return publisher.preview(
        await prepareChange(
          new Forge(project.origin),
          new Forge(project.upstream ?? project.origin),
          a.title,
          a.body,
          a.branch,
          a.base,
          a.draft,
        ),
      );
    },
    planned,
  );
  tool(
    "comment_preview",
    "Prepare a comment on an issue or PR/MR.",
    { repo, id, kind, body },
    async (a) =>
      publisher.preview(
        prepareComment(await forge(a.repo), a.kind, a.id, a.body),
      ),
    planned,
  );
  tool(
    "review_preview",
    "Prepare a GitHub COMMENT review or GitLab MR note. Provide the exact head SHA reviewed.",
    { repo, id, body, reviewedSha: sha },
    async (a) =>
      publisher.preview(
        await prepareReview(await forge(a.repo), a.id, a.body, a.reviewedSha),
      ),
    planned,
  );
  const accountPage = { page: id.default(1), limit: id.max(50).default(20) };
  tool(
    "github_repositories",
    "List accessible GitHub repositories, including those outside the workspace.",
    { ...accountPage, ownedOnly: z.boolean().default(false) },
    (a) => github.repositories(a),
    items,
  );
  tool(
    "github_notifications",
    "List GitHub notifications without marking them read. Defaults to unread threads.",
    {
      ...accountPage,
      all: z.boolean().default(false),
      participating: z.boolean().default(false),
    },
    (a) => github.notifications(a),
    items,
  );
  tool(
    "github_create_preview",
    "Preview only. Create a personal repository. Private by default.",
    actions.create,
    async (a) =>
      publisher.preview(await github.prepare({ action: "create", ...a })),
    planned,
  );
  tool(
    "github_fork_preview",
    "Preview only. Fork a GitHub repository into the signed-in account.",
    actions.fork,
    async (a) =>
      publisher.preview(await github.prepare({ action: "fork", ...a })),
    planned,
  );
  tool(
    "github_branch_preview",
    "Preview only. Create a remote branch from the current tip of a GitHub branch.",
    actions.branch,
    async (a) =>
      publisher.preview(await github.prepare({ action: "branch", ...a })),
    planned,
  );
  tool(
    "github_push_preview",
    "Preview only. Push the checked-out commit to the same branch on GitHub origin. No force or uncommitted files. Inspect history first.",
    actions.push,
    async (a) =>
      publisher.preview(await github.prepare({ action: "push", ...a })),
    planned,
  );
  tool(
    "github_approve_preview",
    "Preview only. Approve someone else's open PR at its exact reviewed head.",
    actions.approve,
    async (a) =>
      publisher.preview(await github.prepare({ action: "approve", ...a })),
    planned,
  );
  tool(
    "github_merge_preview",
    "Preview only. Merge an open PR at its exact reviewed head into its base branch.",
    actions.merge,
    async (a) =>
      publisher.preview(await github.prepare({ action: "merge", ...a })),
    planned,
  );
  tool(
    "github_labels",
    "List label definitions on one GitHub repository.",
    { ...accountPage, project: projectName },
    (a) => github.labels(a),
    items,
  );
  tool(
    "github_label_definition_preview",
    "Preview only. Create, update or delete a repository-wide label definition. For a single issue or PR use github_label_preview.",
    actions.definition,
    async (a) =>
      publisher.preview(await github.prepare({ action: "definition", ...a })),
    planned,
  );
  tool(
    "github_label_preview",
    "Preview only. Add or remove a label on an issue or PR.",
    actions.label,
    async (a) =>
      publisher.preview(await github.prepare({ action: "label", ...a })),
    planned,
  );
  tool(
    "github_assignees_preview",
    "Preview only. Add or remove assignees on an issue or PR.",
    actions.assignees,
    async (a) =>
      publisher.preview(await github.prepare({ action: "assignees", ...a })),
    planned,
  );
  tool(
    "github_rerun_preview",
    "Preview only. Restart failed jobs or the entire failed Actions workflow. May consume CI minutes.",
    actions.rerun,
    async (a) =>
      publisher.preview(await github.prepare({ action: "rerun", ...a })),
    planned,
  );
  tool(
    "github_delete_preview",
    "Preview only. Delete a remote GitHub repository. Destructive. Requires admin access and exact owner/name at publish.",
    actions.delete,
    async (a) =>
      publisher.preview(await github.prepare({ action: "delete", ...a })),
    planned,
  );
  tool(
    "publish",
    "Execute one preview within five minutes only after explicit human approval. For repository deletion also supply confirmTarget as the exact owner/name.",
    {
      confirmationId: z.string().uuid(),
      confirmTarget: projectName.optional(),
    },
    async (a) => publisher.publish(a.confirmationId, a.confirmTarget),
    { project: z.string(), id: z.number().optional() },
  );

  return server;
}
