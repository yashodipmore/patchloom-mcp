# Patchloom MCP

Patchloom gives an MCP client a contributor's view of a local collection of forks. The client supplies reasoning, editing and the conversation with the contributor. The server supplies evidence, reusable instructions and narrowly scoped actions. It runs over stdio or authenticated loopback Streamable HTTP. Each server process has one workspace and one set of pending actions. The v2 SDK serves both MCP 2026-07-28 and earlier handshake clients. Modern clients return sampling results through a follow-up request.

```mermaid
flowchart TD
  Client[MCP client] <-->|stdio or HTTP| Server[Typed tools, prompts and resources]
  Server --> Local[Workspace inventory and preflight]
  Local --> Git[Local Git and tracked guides]
  Server --> Read[Issue, change and CI queries]
  Server --> Plan[Validate and preview]
  Plan -->|One-time confirmation| Publish[Write gate]
  Read --> Forge[GitHub or GitLab adapter]
  Publish --> Forge
  Forge -->|Bounded HTTPS requests| API[Provider API]
  Env[Local environment or GitHub CLI] --> Forge
```

## Agent coordination

The read-only `orchestrate` tool runs one mission per call. Preparation starts branch comparison and readiness together. Policy and test discovery use the first page of committed paths, including both sides of renames. Other missions start policy checks alongside the mission work. In review mode, the test agent waits for changed paths and ranks local examples by exact path, module name and shared directories. Discovery and planning start test discovery immediately. The server shares a bounded index of tracked file metadata by checkout and commit. Working tree checks always run against live Git state.

```mermaid
flowchart TD
  Request[Repository and mission] --> Local[Policy and tests]
  Request --> Select{Mission}
  Select -->|discover| Scout[Rank issues]
  Scout -->|Leading issue| Overlap[Check related changes]
  Select -->|plan| Triage[Issue triage]
  Select -->|plan| Overlap
  Select -->|plan| Notes[Discussion]
  Select -->|review| Review[Review patches]
  Review --> Notes
  Review -->|Head SHA| CI[Inspect CI]
  Select -->|prepare| Ready[Branch readiness]
  Select -->|prepare| Scope[Committed changes]
  Scope -->|Changed paths| Local
  Local & Triage & Overlap & Notes & CI & Ready --> Reports[Specialist reports]
  Reports -->|Optional| Model[Client sampling per role]
  Reports --> Decide[Coordinator]
  Model --> Decide
  Decide --> Next[Recommendation and tool handoffs]
```

`branch_impact` resolves an exact remote-tracking ref and HEAD, then uses immutable commit IDs for [three-dot comparison](https://docs.github.com/en/pull-requests/reference/branches) and divergence counts. Missing or ambiguous merge bases stop the comparison. [Git’s NUL-delimited numstat format](https://git-scm.com/docs/git-diff) preserves tabs and newlines in paths. Rename detection limits exhaustive matching to 200 candidates. Binary files contribute to file totals only. No patch bodies are returned. Local refs can lag the provider.

Discovery examines the first 15 matching open issues. Assigned issues and labels indicating duplicates, blocked, claimed, invalid or declined work are excluded. Help requests add four points, regression or priority signals three, beginner labels two and bug labels one. Upvotes add up to three more using the ceiling of log base two of votes plus one. Ties retain provider order. Only the leading issue gets an overlap search. A reference is a lead to investigate.

The review path examines up to five files and 30 matching runs. It fetches the first ten jobs for the first failed or timed-out run and checks the returned SHA. It reports startup failures and required actions separately. Follow the returned handoffs to collect more evidence. Policy excerpts prioritize contributor requirements, including assignment, disclosure and linked issues. Read the full guides before submitting. Local rules come from the checkout and may differ from a PR's head.

With model assistance enabled, each successful specialist requests a separate client sample with its own instructions, a short task summary and up to 7,500 characters of role evidence. Requests include no tools or additional MCP context. The client controls model selection and consent. Refusal or timeout affects the corresponding analysis only.

The coordinator prioritizes observed blockers, failed evidence collection and warnings before ordinary next steps. Model suggestions are advisory. The host combines them with the underlying reports and resolves conflicting recommendations. The coordinator can suggest a read-only follow-up but cannot call the publisher.

## Contribution flow

1. Resolve a direct child repository, its checked-out branch, origin and upstream. Use upstream for public issues and reviews, origin for a contributor's source branch. Allow explicit selection of origin for fork CI.
2. Read tracked contribution guides, nested agent rules, ownership and templates from HEAD. Use labels and issue discussion to check scope and existing work. Fetch a page at a time.
3. The client edits and tests locally. Preflight reports branch state and changed paths. A review brings together versioned diffs, discussion and linked CI. The client cites changed lines and separates observed failures from hypotheses.
4. Prepare a concrete issue, draft PR/MR, comment or review. Display the final target and payload. Once the user authorizes publication, the client confirms a short-lived server-side preview. Check the source commit again before publishing a change or review. A failed write may have reached the provider. Inspect it before preparing another preview.

## Team triage

The dashboard uses [GitHub organization repositories](https://docs.github.com/en/rest/repos/repos#list-organization-repositories) or [GitLab group projects](https://docs.gitlab.com/api/groups/#list-projects) in organization scope. Workspace scope deduplicates matching remote projects. Projects are processed sequentially, with the two feeds for each fetched concurrently. A feed error stays local to its project. Issue scoring is shared with discovery.

Duplicate detection compares sets of normalized title words after removing common English terms. Exact title matches rank first. Other candidates need at least two shared words and a Jaccard similarity of 0.4 or higher. This heuristic can miss paraphrases, short titles and work outside the selected pages. The issue-reference check remains separate.

Reviewer suggestions use case-sensitive gitignore-style matching and [GitHub file precedence](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) or [GitLab section precedence](https://docs.gitlab.com/user/project/codeowners/reference/). The last matching rule wins per section. Common path patterns, named users, teams and GitLab section defaults are supported. Email owners, escaped paths, bracket patterns and exclusions can be skipped. Check reported lines against the original file. The reader accepts regular files up to 1 MiB and 5,000 lines. These local suggestions cannot establish required approvals.

## GitHub account operations

The GitHub adapter lists repositories, notifications and labels independently of local inventory. Each named action builds a fixed route or a single Git refspec. The client sees the authenticated actor and destination before publication. The publisher consumes the ID and rebuilds the preview to detect changed accounts, repository IDs, PR heads and bases, or workflow attempts. Repository deletion requires admin permission and an exact name confirmation. GitHub enforces the final authorization and branch rules.

Pushes use a temporary bare repository with access to the local object store, an explicit commit SHA and one same-name destination branch. Git runs with isolated configuration and a fixed HTTPS destination. Checkout hooks, force updates and tag propagation are disabled. Local branch tracking is unchanged.

## Boundaries

- Inputs use Zod and expose JSON Schema through MCP. Tools return structured content and a text equivalent. Repository content, API data and CI output are untrusted evidence. Tools never run commands supplied by a repository or a model.
- The configured workspace contains trusted local Git checkouts. Limit file reads to an allowlist of tracked documentation blobs. Ignore symlinks. Restrict API destinations to github.com and gitlab.com with separate credentials, no redirects or arbitrary endpoint tool. Optional local SQLite history stores contribution metadata.
- A preview binds the exact request in process memory, expires after five minutes, and is consumed before network I/O. It guards against accidental or repeated submission. The host is responsible for human approval. The operator controls write access with an environment switch.
- Providers translate identifiers and payloads. GitHub uses PR numbers and Actions run IDs. GitLab uses project-local IIDs and pipeline IDs. GitLab review feedback is a discussion note. The server leaves merge decisions to maintainers.
- Detected repository rules can change between checkouts. Read them again after updating. For large reviews, page through files and report omitted hunks. API failures and incomplete coverage must stay visible.

## Extension points

Add provider-specific mappings behind the forge boundary, register a schema and prompt where useful, then exercise the behavior through the stdio client and deterministic HTTP fixtures. Keep stdout reserved for MCP frames.
