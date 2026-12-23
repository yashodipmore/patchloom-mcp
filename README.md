# Patchloom MCP

[![CI](https://github.com/yashodipmore/patchloom-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/yashodipmore/patchloom-mcp/actions/workflows/ci.yml)
![Node.js 22.13 or newer](https://img.shields.io/badge/Node.js-22.13%2B-417E38)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)

**Give your coding assistant the context to contribute to a project.** Patchloom is a local [Model Context Protocol](https://modelcontextprotocol.io/) server for GitHub and GitLab. It reads contribution rules from your checkout, finds issues and related work upstream, and brings pull request diffs, discussions and CI results into your editor.

[Quickstart](#quickstart) · [Tools](#tools) · [Configuration](#credentials-and-publishing) · [Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md)

> “Find an unassigned issue in LangChain. Check whether someone already has a PR open, then show me the relevant package rules and two nearby tests I can use as examples.”

Patchloom follows your Git remotes. It looks for issues in `upstream`, checks your pushed feature branch on `origin`, and previews a draft PR or MR against the project's default branch. **Publishing is disabled by default.**

## Quickstart

You’ll need Node.js 22.13 or newer, npm, Git with `--no-lazy-fetch` support, and an MCP client. From the directory containing your trusted GitHub or GitLab checkouts, run the following commands.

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

### Other MCP clients

For clients that use an `mcpServers` configuration, replace both paths in this example with local absolute paths.

```json
{
  "mcpServers": {
    "patchloom": {
      "command": "node",
      "args": ["/path/to/patchloom-mcp/dist/index.js"],
      "env": { "PATCHLOOM_WORKSPACE": "/path/to/OSS" }
    }
  }
}
```

After connecting, ask the assistant to call `workspace_list`. You should see each supported checkout, its current branch and its remotes. Check `skipped` for folders without a supported Git checkout. Direct execution of `node dist/index.js` waits for MCP messages on stdin.

## Try a workflow

Use your local directory name for `repo`. The assistant interprets results and handles edits and tests in your development environment.

| Prompt                 | Example request                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `start_contribution`   | “Find a small bug in Ollama. Check assignments, recent discussion and competing PRs before recommending it.” |
| `report_issue`         | “Read the bug report template, check for duplicates and draft an issue from my reproduction.”                |
| `prepare_pull_request` | “Check my branch against project conventions and preview a draft PR using the tracked template.”             |
| `review_change`        | “Review PR #42. Trace the changed behavior and cite files and lines for each finding.”                       |
| `diagnose_ci`          | “Inspect Actions run 12345 on my fork and identify the first failing step.”                                  |

The numbers above are examples. For GitLab, supply the project-local MR number or pipeline ID. For CI on your fork, select `origin`.

## Tools

| Task                       | Tools                                                                  | What to expect                                                                    |
| -------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Understand the checkout    | `workspace_list`, `local_preflight`                                    | Remotes, branches, working tree, recent commit subjects and local tracking state  |
| Follow project conventions | `project_guides`, `project_patterns`                                   | Tracked guides, templates, package configs, test paths and CI definitions at HEAD |
| Choose work                | `issue_search`, `issue_get`, `change_search`                           | Open items by phrase or label, assignment and links                               |
| Review a change            | `change_review`, `discussion`                                          | File patches, head commit, conversation, GitHub review and inline threads         |
| Diagnose CI                | `pipeline_list`, `pipeline_review`                                     | Runs by SHA, job links, GitHub failed steps and GitLab failure reasons            |
| Draft submissions          | `issue_preview`, `change_preview`, `comment_preview`, `review_preview` | Exact destination and proposed request                                            |
| Submit                     | `publish`                                                              | One confirmed preview per call when enabled                                       |

All tools expose input and output schemas via MCP. Use `tools/list` for current details. Each prompt accepts `repo` and optional `focus`. The same instructions are available at `patchloom://playbook`.

Example tool arguments for LangChain

```json
[
  {
    "name": "project_guides",
    "arguments": { "repo": "langchain", "path": "AGENTS.md" }
  },
  {
    "name": "project_patterns",
    "arguments": { "repo": "langchain", "directory": "libs/core" }
  },
  {
    "name": "issue_search",
    "arguments": {
      "repo": "langchain",
      "label": "good first issue",
      "limit": 5
    }
  }
]
```

Use `nextPage` for lists. A full final page can lead to an empty page. For long guides, use `nextOffset` as `offset`. For diffs, pass `nextPatchOffset` as `patchOffset` on the same page until all files are covered. Check that the head SHA stays consistent. Providers can omit binary or oversized patches. Discussion and issue bodies may be excerpted. CI evidence covers jobs and step metadata. Follow job links for full logs.

## Credentials and publishing

Patchloom reads `.env` beside package.json on startup. Process environment variables take precedence. Relative paths resolve from the installation directory.

| Variable              | Purpose                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `PATCHLOOM_WORKSPACE` | Parent of trusted checkouts. Defaults to `..`. Only direct folders with a real `.git` directory and supported origin are included. |
| `GITHUB_TOKEN`        | GitHub API authentication. `GH_TOKEN` is an alternative.                                                                           |
| `PATCHLOOM_GH`        | Optional path to a signed-in GitHub CLI executable. Used when both GitHub token variables are empty.                               |
| `GITLAB_TOKEN`        | GitLab personal access token. Required for protected endpoints including discussion notes.                                         |
| `PATCHLOOM_WRITES`    | Defaults to `false`. Only the exact value `true` enables confirmations.                                                            |

Use anonymous access for supported public reads or grant the minimum provider permissions for the tasks you need. Keep local credentials in the ignored environment file or a keyring. Treat remote text as untrusted. Review the proposed target, title and body before authorizing a write.

For publishing, enable writes locally and restart the client. Configure the client to ask before calling `publish`. A preview returns a five-minute single-use `confirmationId` to that same session. The client must obtain human approval. The server can check the ID, expiry and applicable commit SHA. It cannot verify who approved the preview. If a submission times out, check the provider before preparing another.

Use a pushed feature branch for `change_preview`. The target defaults to upstream's default branch and the change defaults to draft. GitHub review feedback uses COMMENT. GitLab feedback creates a merge request note. Local editing, committing, pushing, approving and merging stay with the contributor and their client.

## Contributing

Start with the [contributor guide](CONTRIBUTING.md) and [architecture diagram](ARCHITECTURE.md). The test suite uses temporary Git checkouts, a real MCP stdio client and simulated provider writes. You can run it offline after installing dependencies.

[Report a bug](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=bug.yml) · [Suggest a feature](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=feature.yml) · [Report a security issue privately](SECURITY.md)
