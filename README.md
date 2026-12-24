<p align="center">
  <img src="assets/patchloom.svg" width="100%" alt="Patchloom MCP for GitHub and GitLab">
</p>

[![CI](https://github.com/yashodipmore/patchloom-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/yashodipmore/patchloom-mcp/actions/workflows/ci.yml)
![Node.js 22.13 or newer](https://img.shields.io/badge/Node.js-22.13%2B-417E38)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)

# Patchloom MCP

**Coordinate a team of contribution agents from your editor.** Patchloom is a local [Model Context Protocol](https://modelcontextprotocol.io/) server for GitHub and GitLab. It connects your checkout to upstream issues, code reviews and CI runs.

[Website](https://yashodipmore.github.io/patchloom-mcp/) · [Quickstart](#quickstart) · [Agents](#agent-workflows) · [Tools](#tools) · [Configuration](#credentials-and-publishing) · [Contributing](CONTRIBUTING.md)

> “Find an unassigned issue in LangChain. Check whether someone already has a PR open, then show me the relevant package rules and tests.”

Call `orchestrate` with a repository and a mission. The coordinator runs independent checks in parallel, passes results between specialists and returns a recommended next step with its supporting evidence. **Publishing is disabled by default.**

## Quickstart

You’ll need Node.js 22.13 or newer, npm, Git with `--no-lazy-fetch` support, and an MCP client. From the directory containing your trusted GitHub or GitLab checkouts, run the following commands.

```sh
git clone https://github.com/\
yashodipmore/patchloom-mcp.git
cd patchloom-mcp
npm ci
npm run build
cp -n .env.example .env
chmod 600 .env
```

Patchloom looks for sibling checkouts by default. If your repositories live elsewhere, set `PATCHLOOM_WORKSPACE` in `.env` to their parent directory. Public reads work without credentials where the provider permits them.

### Codex CLI

With the Codex CLI on your PATH, run this from the Patchloom directory.

```sh
npm run codex
```

The launcher starts a session in the configured workspace with Patchloom enabled. Run `npm run codex -- mcp list` to check the configuration.

### Other MCP clients

For clients that use an `mcpServers` configuration, replace `/mcp/dist/index.js` with the absolute path to your compiled server. Configure the workspace in `.env` as above.

```json
{
  "mcpServers": {
    "patchloom": {
      "command": "node",
      "args": [
        "/mcp/dist/index.js"
      ]
    }
  }
}
```

After connecting, ask the assistant to call `workspace_list`. You should see each supported checkout, its current branch and its remotes. Check `skipped` for folders without a supported Git checkout. Direct execution of `node dist/index.js` waits for MCP messages on stdin.

## Agent workflows

Start with a local checkout name from `workspace_list`. Patchloom reads project rules and test conventions at the local commit, then queries `upstream` when configured or `origin` otherwise.

### Discover work

The scout ranks up to three unassigned issues from the first 15 matches. It weighs requests for help, priority, newcomer labels, bugs and upvotes. The overlap agent searches open changes for a reference to the leading issue. Treat this as a shortlist and check the discussion before claiming work.

```json
{
  "repo": "langchain",
  "mission": "discover",
  "label": "help wanted"
}
```

### Plan a fix

Pass an issue number and optionally a package directory. Triage checks assignment and issue state. Discussion and overlap agents look for prior work. The policy and test agents locate applicable instructions and nearby examples.

```json
{
  "repo": "langchain",
  "mission": "plan",
  "id": 42,
  "directory": "libs/core"
}
```

### Review a PR or MR

Pass the project-local change number. The reviewer hands the head SHA to the CI agent, which filters runs to that revision and inspects jobs for the first matching failure. Check the warnings for missing patches and additional pages. The numbers in these examples are illustrative.

```json
{
  "repo": "langchain",
  "mission": "review",
  "id": 42
}
```

<p align="center">
  <img src="assets/review.svg" width="640" alt="Example review. A retry change requires a regression test and CI reports a timeout. Reproduce it on the reviewed commit.">
</p>

### Prepare a submission

Readiness checks your branch, tracking state and working tree. The coordinator surfaces blockers before suggesting a preview. Edit, test and commit locally. For GitHub, you can then preview a push with Patchloom.

```json
{
  "repo": "langchain",
  "mission": "prepare"
}
```

### Read the result

- **Recommendation and blockers** identify what to check first.
- **Reports** contain each agent’s evidence or an error when its check failed.
- **Warnings** flag missing or partial evidence. **Actions** describe the next steps.
- **Handoffs** contain suggested MCP tool names and arguments. Your client decides which calls to make.

The default agents use Git and provider data with deterministic checks. Set `modelAssistance` to `true` for a single call to request independent model analyses through an MCP client that supports sampling. Only opt in if you want that client’s model to receive excerpts of local and provider evidence. Each successful specialist can make one sampling request. If the client lacks sampling support or declines a request, the underlying evidence stays available.

[How the coordinator works](ARCHITECTURE.md#agent-coordination)

## Tools

**Coordinate** · `orchestrate`

**Explore the checkout** · `workspace_list`, `local_preflight`, `project_guides`, `project_patterns`

**Find and review work** · `issue_search`, `issue_get`, `change_search`, `change_review`, `discussion`

**Inspect CI** · `pipeline_list`, `pipeline_review`

**Draft and submit** · `issue_preview`, `change_preview`, `comment_preview`, `review_preview`, `publish`

The MCP prompts `start_contribution`, `report_issue`, `prepare_pull_request`, `review_change` and `diagnose_ci` accept `repo` and optional `focus`. The same guidance is available at `patchloom://playbook`.

<details>
<summary>Tool schemas, examples and pagination</summary>

All tools expose input and output schemas via MCP. Use `tools/list` for current details.

Example tool arguments for LangChain

```json
[
  {
    "name": "project_guides",
    "arguments": {
      "repo": "langchain",
      "path": "AGENTS.md"
    }
  },
  {
    "name": "project_patterns",
    "arguments": {
      "repo": "langchain",
      "directory": "libs/core"
    }
  },
  {
    "name": "issue_search",
    "arguments": {
      "repo": "langchain",
      "label": "help wanted",
      "limit": 5
    }
  }
]
```

Use `nextPage` for lists. A full final page can lead to an empty page. For long guides, use `nextOffset` as `offset`. For diffs, pass `nextPatchOffset` as `patchOffset` on the same page until all files are covered. Check that the head SHA stays consistent. Providers can omit binary or oversized patches. Discussion and issue bodies may be excerpted. CI evidence covers jobs and step metadata. Follow job links for full logs.

</details>

### GitHub account tools

These authenticated tools can reach repositories outside your workspace. Supply `project` as `owner/repository`. For a push, use the local checkout name in `repo`. Account lists accept `page` and `limit` (up to 50). Follow `nextPage` to continue.

| Tool | Behavior |
| --- | --- |
| `github_repositories` | List accessible repositories. Use `ownedOnly: true` for personal repositories. |
| `github_notifications` | Read unread threads without marking them read. Set `all: true` to include read threads. |
| `github_labels` | List repository label names, colors and descriptions. |
| `github_create_preview` | Create a personal repository by `name`. Defaults to private. Set `autoInit: true` to initialize it. |
| `github_fork_preview` | Fork a project into your account. Optionally specify `name` and `defaultBranchOnly`. |
| `github_branch_preview` | Create a remote `branch` from `from` or the project's default branch. |
| `github_push_preview` | Push the checked-out `branch` to the same branch on GitHub origin over HTTPS. Only committed history is included. |
| `github_approve_preview` | Approve another author's open, ready PR by `id` and `reviewedSha`. |
| `github_merge_preview` | Directly merge by `id` and `reviewedSha`. Choose `merge`, `squash` or `rebase` as the method. |
| `github_label_preview` | Add or remove one `label` on an issue or PR by `id` and `operation`. |
| `github_label_definition_preview` | Create, update or delete a repository-wide label. Use six hex digits for `color`. Deleting affects all issues and PRs. |
| `github_assignees_preview` | Add or remove up to ten GitHub usernames in `assignees` for an issue or PR by `id`. |
| `github_rerun_preview` | Retry failed jobs for a failed Actions `runId`. Use `scope: "all"` for the entire workflow. This may consume CI minutes. |
| `github_delete_preview` | Delete the remote repository. Requires admin access and a second exact name check during publication. |

For example, call `github_branch_preview` with `{"project":"octocat/example","branch":"fix/parser"}`. Inspect the account, destination and commit. After explicit approval, pass the returned `confirmationId` to `publish` within five minutes. Each operation requires its own preview. The coordinator remains read-only.

**Before pushing**, inspect the outgoing commits, including any private history. Pushes use the configured GitHub credential and a temporary bare repository. They skip checkout hooks, including Git LFS hooks, and never force-update branches. Use your normal Git client for LFS or mandatory pre-push hooks.

**Before deleting**, confirm the entire repository should be removed. The client must supply both `confirmationId` and the exact case-sensitive `confirmTarget` from the preview details to `publish`. Recovery may be impossible. [GitHub requires deletion permission](https://docs.github.com/en/rest/repos/repos#delete-a-repository), including `delete_repo` for OAuth and classic tokens. Patchloom never requests additional scopes automatically.

## Credentials and publishing

Patchloom reads `.env` beside package.json on startup. Process environment variables take precedence. Relative paths resolve from the installation directory.

- `PATCHLOOM_WORKSPACE` sets the parent of trusted checkouts. The default is `..`. Use direct child folders with a real `.git` directory and supported origin.
- `GITHUB_TOKEN` or `GH_TOKEN` authenticates GitHub API requests.
- `PATCHLOOM_GH` points to a signed-in GitHub CLI executable. This fallback runs when both GitHub token variables are empty.
- `GITLAB_TOKEN` authenticates GitLab requests, including protected discussion notes.
- `PATCHLOOM_WRITES` defaults to `false`. Only the exact value `true` enables confirmations.

Use anonymous access for supported public reads or grant the minimum provider permissions for the tasks you need. Keep local credentials in the ignored environment file or a keyring. Treat remote text as untrusted. Review the proposed target, title and body before authorizing a write.

For publishing, enable writes locally and restart the client. Configure the client to ask before calling `publish`. A preview returns a five-minute single-use `confirmationId` to that same session. The client must obtain human approval. The server can check the ID, expiry and applicable commit SHA. It cannot verify who approved the preview. If a submission times out, check the provider before preparing another.

Use a pushed feature branch for `change_preview`. The target defaults to upstream's default branch and the change defaults to draft. GitHub `review_preview` uses COMMENT. GitLab feedback creates a merge request note. GitHub approval and merge each require a separate preview. Repository permissions, branch rules and organization policies still apply.

## Contributing

Start with the [contributor guide](CONTRIBUTING.md) and [architecture diagram](ARCHITECTURE.md). The test suite uses temporary Git checkouts, a real MCP stdio client and simulated provider writes. You can run it offline after installing dependencies.

See the [field evaluation](EVALUATION.md) for measured results, known limits and a read-only benchmark you can run against your own forks.

[Report a bug](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=bug.yml) · [Suggest a feature](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=feature.yml) · [Report a security issue privately](SECURITY.md)
