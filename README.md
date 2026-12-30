<p align="center">
  <img src="assets/patchloom.svg" width="100%" alt="Patchloom MCP for GitHub and GitLab">
</p>

[![npm version](https://img.shields.io/npm/v/patchloom-mcp?color=CB3837&logo=npm&logoColor=white&label=npm&style=flat-square)](https://www.npmjs.com/package/patchloom-mcp)
[![GitHub release](https://img.shields.io/github/v/release/yashodipmore/patchloom-mcp?color=7048B6&logo=github&label=release&style=flat-square)](https://github.com/yashodipmore/patchloom-mcp/releases/latest)
[![MCP Registry](https://img.shields.io/badge/MCP-Registry-5B42C9?logo=modelcontextprotocol&logoColor=white&style=flat-square)](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.yashodipmore%2Fpatchloom-mcp/versions/latest)
[![MIT license](https://img.shields.io/github/license/yashodipmore/patchloom-mcp?color=D97706&style=flat-square)](LICENSE)
[![CI status](https://img.shields.io/github/actions/workflow/status/yashodipmore/patchloom-mcp/ci.yml?branch=main&label=CI&style=flat-square)](https://github.com/yashodipmore/patchloom-mcp/actions/workflows/ci.yml)
[![Node.js 22.13 or newer](https://img.shields.io/badge/Node.js-22.13%2B-417E38?logo=nodedotjs&logoColor=white&style=flat-square)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white&style=flat-square)](https://www.typescriptlang.org/)

# Patchloom MCP

**Coordinate a team of contribution agents from your editor.** Patchloom is a local [Model Context Protocol](https://modelcontextprotocol.io/) server for GitHub and GitLab. It connects your checkout to upstream issues, code reviews and CI runs.

[Website](https://yashodipmore.github.io/patchloom-mcp/) · [Quickstart](#quickstart) · [Agents](#agent-workflows) · [Tools](#tools) · [Configuration](#credentials-and-publishing) · [Contributing](CONTRIBUTING.md)

> “Find an unassigned issue in LangChain. Check whether someone already has a PR open, then show me the relevant package rules and tests.”

Call `orchestrate` with a repository and a mission. The coordinator runs independent checks in parallel, passes results between specialists and returns a recommended next step with its supporting evidence. **Publishing is disabled by default.**

## Quickstart

### Run from npm

Open the folder containing your Git checkouts and run [Patchloom MCP from npm](https://www.npmjs.com/package/patchloom-mcp) with Node.js 22.13 or newer and Git installed.

```sh
npx -y patchloom-mcp
```

Patchloom runs over stdio and waits for an MCP client. For an editor or desktop client, set the command to `npx` and the arguments to `["-y", "patchloom-mcp"]`. Set `PATCHLOOM_WORKSPACE` to the absolute path of your checkout folder. Call `workspace_list` to verify the connection.

### VS Code and Claude Desktop

[Install in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522patchloom%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522https%253A%252F%252Fgithub.com%252Fyashodipmore%252Fpatchloom-mcp%252Freleases%252Fdownload%252Fv0.2.0%252Fpatchloom-mcp-0.2.0.tgz%2522%255D%252C%2522env%2522%253A%257B%2522PATCHLOOM_WORKSPACE%2522%253A%2522%2524%257BworkspaceFolder%257D%2522%252C%2522PATCHLOOM_WRITES%2522%253A%2522false%2522%257D%257D) · [Download the Claude Desktop bundle](https://github.com/yashodipmore/patchloom-mcp/releases/download/v0.2.0/patchloom-mcp.mcpb) · [MIT license](LICENSE)

The VS Code installer starts the pinned v0.2.0 release via `npx` with publishing disabled. Open the folder containing your checkouts in VS Code. Run **MCP: List Servers** and start **patchloom**. To use a different parent folder, edit `PATCHLOOM_WORKSPACE` in the server configuration.

### Build from source

From the folder containing your trusted GitHub or GitLab checkouts, run the following commands. Use Git with `--no-lazy-fetch` support.

```sh
git clone https://github.com/yashodipmore/patchloom-mcp.git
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

### Claude Desktop, Cursor and Windsurf

In Claude Desktop, open the downloaded MCP bundle and select the folder containing your repositories. For manual setup, merge the following entry into the appropriate client configuration. Replace the workspace path with an absolute path, then restart the client.

| Client | Configuration |
| --- | --- |
| Claude Desktop | Settings → Developer → Edit Config (`claude_desktop_config.json`) |
| Cursor | `~/.cursor/mcp.json` or the project’s `.cursor/mcp.json` |
| Windsurf | Cascade → MCP Servers → View raw config, typically `~/.codeium/windsurf/mcp_config.json` |

```json
{
  "mcpServers": {
    "patchloom": {
      "command": "npx",
      "args": ["-y", "patchloom-mcp"],
      "env": { "PATCHLOOM_WORKSPACE": "/absolute/path/to/OSS" }
    }
  }
}
```

For a local build, use `node` as the command and `["/absolute/path/to/patchloom-mcp/dist/index.js"]` as the arguments. The packaged server defaults to its launch directory. The Git checkout defaults to its parent directory.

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

> “What will my PR change against upstream/main? Which package instructions and tests should I check before I push?”

In a [source build](#build-from-source), call `orchestrate` with the intended target. The scope agent compares committed changes from the merge base to HEAD. Readiness checks the working tree separately. The coordinator flags empty comparisons, target divergence and incomplete evidence. It uses the first 25 changed files to find nearby test examples and applicable `AGENTS.md` files.

```json
{
  "repo": "langchain",
  "mission": "prepare",
  "base": "upstream/main"
}
```

For the comparison alone, call `branch_impact` in the `local` toolset.

```json
{ "repo": "langchain", "base": "upstream/main", "limit": 10 }
```

- Both calls use local remote-tracking refs. Check freshness first. Omitting `base` selects `upstream/HEAD` if upstream is configured, otherwise `origin/HEAD`. If the selected ref is missing, pass an existing branch such as `origin/main`. Patchloom never fetches during this check.
- `ahead` and `behind` count commits unique to HEAD and the target respectively. File and line totals cover the entire comparison. Binary files have null line counts. Renames detected by Git include `previousPath`.
- Pass `nextOffset` as `offset` until it is null. Each page (1–50 files) has its own test suggestions and rules. Restart if `head` or `baseSha` changes between pages. Read the guides, inspect the patch and run tests locally. This tool returns metadata only.

### Coordinate work across a team

These read-only tools are available in the [source build](#build-from-source). Run `contribution_dashboard` to shortlist unassigned issues and non-draft changes across matching checkouts. Set `scope` to `organization` to include accessible repositories without a checkout.

```json
{
  "provider": "github",
  "namespace": "langchain-ai",
  "scope": "organization",
  "limit": 3
}
```

- The default `workspace` scope groups checkouts by upstream project, falling back to origin. Organization scope lists a GitHub organization or a GitLab group including subgroups. It may return private metadata visible to your credentials. The `dashboard` toolset controls access.
- Follow `nextPage` with the same `limit` (1–5 projects). Each project samples up to 15 open issues and 15 open changes, with up to three suggestions per feed. Check `more`, `incomplete` and feed errors. A page uses two feed calls per project plus one listing call in organization scope.
- Before opening an issue, call `duplicate_check` with `repo` and a proposed `title`. Pass `issue` to exclude the original issue. Title comparison runs locally. Optional `search` sends a phrase to both provider feeds. Each call checks one page of open issues and changes (default 15 each, maximum 30). Inspect shared words, discussion and additional pages before concluding that work overlaps.
- Before requesting reviews, call `reviewer_suggestions` with the same arguments as `branch_impact`. It reads the target commit’s CODEOWNERS, including both paths of detected renames. Verify rule lines, `skippedLines`, reviewer eligibility and provider requirements. It never contacts reviewers.
- For CI, call `pipeline_review` with `repo` and run `id`. The run and individual jobs can include a `diagnosis` category and next check based on status, provider reasons and failed steps. Check `allowedFailure` and logs on the reported SHA before deciding whether a failure blocks the change. Patchloom does not download raw logs.

### Read the result

- **Recommendation and blockers** identify what to check first.
- **Reports** contain each agent’s evidence or an error when its check failed.
- **Warnings** flag missing or partial evidence. **Actions** describe the next steps.
- **Handoffs** contain suggested MCP tool names and arguments. Your client decides which calls to make.

The default agents use Git and provider data with deterministic checks. Set `modelAssistance` to `true` for a single call to request independent model analyses through an MCP client that supports sampling. Only opt in if you want that client’s model to receive excerpts of local and provider evidence. Each successful specialist can make one sampling request. If the client lacks sampling support or declines a request, the underlying evidence stays available.

[How the coordinator works](ARCHITECTURE.md#agent-coordination)

## Tools

**Coordinate** · `orchestrate`, `solve_issue`, `validate_regression`, `contribution_history`

- Call `solve_issue` with `repo`, issue `id`, relevant paths and source text in `source`, and `modelAssistance: true`. The client must support sampling. After consent, its model receives the supplied excerpt (up to 16,000 characters) and bounded issue and project evidence. Review the proposed diff and regression test before applying them locally.
- Run the same regression test on the baseline and candidate commits. Pass `repo`, `beforeRun`, `beforeSha`, `afterRun`, `afterSha`, and the exact `job` name to `validate_regression`. Optionally specify `remote` as `origin` or `upstream`. The result compares unique named jobs in the same workflow and stage. Verify the individual test in the logs.
- Enable `PATCHLOOM_HISTORY=true` to persist workflow and publication metadata in SQLite under `~/.local/state/patchloom` or `PATCHLOOM_HISTORY_DIR`. Call `contribution_history` with optional `project`, `limit` and `before` (the previous page’s `nextBefore`). History is scoped to the workspace. It stores timestamps, project, operation, issue or PR number, available revision and outcome. Stop the server and remove the database to clear it.

**Explore the checkout** · `workspace_list`, `local_preflight`, `branch_impact`, `reviewer_suggestions`, `project_guides`, `project_patterns`

**Find and review work** · `contribution_dashboard`, `duplicate_check`, `issue_search`, `issue_get`, `change_search`, `change_review`, `discussion`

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

## Access and transports

By default Patchloom exposes all 38 tools. Set `PATCHLOOM_TOOLSETS` to a comma-separated subset of `local,workflows,issues,dashboard,ci,account,contributions,repositories,maintenance,deletion,history,validation`. Set `PATCHLOOM_TOOLS` for an exact allowlist within those groups. For example, `PATCHLOOM_TOOLS=workspace_list,local_preflight` exposes two local checks. Workflows include their own local and provider reads. See the [full tool mapping](src/access.ts).

To permit a specific write, enable writes and include both its preview and `publish` in the tool allowlist. Restart after changing configuration. The server checks tool names at startup and rejects unknown entries.

Stdio is the default. For single-user Streamable HTTP, set a dedicated random `PATCHLOOM_HTTP_TOKEN` of at least 32 characters and run `node dist/index.js --http`. Connect to `http://127.0.0.1:3000/mcp` with `Authorization: Bearer <token>`. Set `PATCHLOOM_PORT` to change the port. Use a private tunnel for remote access. Clients with the same bearer token share permissions and pending previews. Use separate server processes for different users.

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

Run `npm run inspect` for MCP Inspector and `npm run conformance` for the official initialization and stateless protocol scenarios. The conformance fixture adds the required diagnostic tools on an ephemeral loopback port. Run `npm run bundle` to build a read-only MCP bundle with production dependencies.

Start with the [contributor guide](CONTRIBUTING.md) and [architecture diagram](ARCHITECTURE.md). The test suite uses temporary Git checkouts, a real MCP stdio client and simulated provider writes. You can run it offline after installing dependencies.

See the [field evaluation](EVALUATION.md) for measured results, known limits and a read-only benchmark you can run against your own forks.

[Report a bug](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=bug.yml) · [Suggest a feature](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=feature.yml) · [Report a security issue privately](SECURITY.md)
