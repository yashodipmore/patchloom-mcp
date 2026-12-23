#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { PublicError, writable } from "./config.js";
import { Forge } from "./forge.js";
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
import { clientAnalyst, missionInput, orchestrate } from "./orchestrator.js";

const server = new McpServer(
  { name: "patchloom-mcp", version: "0.1.0" },
  { instructions },
);
const publisher = new Publisher();
registerPlaybook(server);

function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (
    args: z.output<z.ZodObject<S>>,
    signal: AbortSignal,
  ) => Promise<Record<string, unknown>>,
  output: z.ZodRawShape = {},
) {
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
        destructiveHint: false,
        idempotentHint: !write && !name.endsWith("_preview"),
        openWorldHint: ![
          "workspace_list",
          "project_guides",
          "project_patterns",
          "local_preflight",
        ].includes(name),
      },
    },
    async (args: unknown, extra) => {
      try {
        const data = await run(inputSchema.parse(args), extra.signal);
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
                message + (write ? " Check the provider before retrying." : ""),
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
      method: z.literal("POST"),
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
  async (args, signal) => orchestrate(args, clientAnalyst(server, signal)),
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
  "workspace_list",
  "Discover fork mappings, current branches and publishing mode.",
  {},
  async () => ({ ...(await inventory()), writesEnabled: writable }),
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
    files: z.array(z.object({ path: z.string(), size: z.number() })).optional(),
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
  { ...items, change: z.object({ number: id, sha: z.string() }).passthrough() },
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
  "Inspect an Actions run or GitLab pipeline by run ID. Return job results, links, failure reasons and available failed steps.",
  { repo, remote, id, ...page },
  async (a) => (await forge(a.repo, a.remote)).jobs(a.id, a),
  { ...items, run: z.record(z.string(), z.unknown()) },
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
tool(
  "publish",
  "Post the exact preview once, within five minutes. Requires PATCHLOOM_WRITES=true and explicit human approval of that preview.",
  { confirmationId: z.string().uuid() },
  async (a) => publisher.publish(a.confirmationId),
  { project: z.string(), id: z.number() },
);

await server.connect(new StdioServerTransport());
