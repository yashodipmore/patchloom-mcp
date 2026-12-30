import { settings } from "./config.js";
const groups: Record<string, string[]> = {
  local: [
    "workspace_list",
    "local_preflight",
    "branch_impact",
    "reviewer_suggestions",
    "project_patterns",
    "project_guides",
  ],
  workflows: ["orchestrate", "solve_issue"],
  dashboard: ["contribution_dashboard"],
  issues: [
    "duplicate_check",
    "issue_search",
    "issue_get",
    "discussion",
    "change_search",
    "change_review",
  ],
  ci: ["pipeline_list", "pipeline_review"],
  account: ["github_notifications", "github_repositories", "github_labels"],
  contributions: [
    "issue_preview",
    "change_preview",
    "review_preview",
    "comment_preview",
  ],
  repositories: [
    "github_create_preview",
    "github_fork_preview",
    "github_branch_preview",
    "github_push_preview",
  ],
  maintenance: [
    "github_assignees_preview",
    "github_label_preview",
    "github_label_definition_preview",
    "github_approve_preview",
    "github_merge_preview",
    "github_rerun_preview",
  ],
  deletion: ["github_delete_preview"],
  history: ["contribution_history"],
  validation: ["validate_regression"],
};
function selection(value: string | undefined, allowed: string[]) {
  if (value === undefined) return new Set(allowed);
  const keys = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (keys.some((k) => !allowed.includes(k)))
    throw new Error(
      "Unknown Patchloom tool or toolset. Check PATCHLOOM_TOOLSETS and PATCHLOOM_TOOLS.",
    );
  return new Set(keys);
}
const enabledGroups = selection(
  settings.PATCHLOOM_TOOLSETS,
  Object.keys(groups),
);
const allTools = Object.values(groups).flat();
const allowed = selection(settings.PATCHLOOM_TOOLS, [...allTools, "publish"]);
export const enabledTools = new Set(
  [...enabledGroups]
    .flatMap((group) => groups[group]!)
    .filter((name) => allowed.has(name)),
);
if (
  allowed.has("publish") &&
  [...enabledTools].some((name) => name.endsWith("_preview"))
)
  enabledTools.add("publish");
