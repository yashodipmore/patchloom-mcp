# Patchloom MCP

Patchloom gives an MCP client a contributor's view of a local collection of forks. The client supplies reasoning, editing and the conversation with the contributor. The server supplies evidence, reusable instructions and narrowly scoped actions. It runs locally over stdio. Each client process has its own workspace and pending actions.

```mermaid
flowchart TD
  Client[MCP client] <-->|stdio| Server[Typed tools, prompts and resources]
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

## Contribution flow

1. Resolve a direct child repository, its checked-out branch, origin and upstream. Use upstream for public issues and reviews, origin for a contributor's source branch. Allow explicit selection of origin for fork CI.
2. Read tracked contribution guides, nested agent rules, ownership and templates from HEAD. Use labels and issue discussion to check scope and existing work. Fetch a page at a time.
3. The client edits and tests locally. Preflight reports branch state and changed paths. A review brings together versioned diffs, discussion and linked CI. The client cites changed lines and separates observed failures from hypotheses.
4. Prepare a concrete issue, draft PR/MR, comment or review. Display the final target and payload. Once the user authorizes publication, the client confirms a short-lived server-side preview. Check the source commit again before publishing a change or review. A failed write may have reached the provider. Inspect it before preparing another preview.

## Boundaries

- Inputs use Zod and expose JSON Schema through MCP. Tools return structured content and a text equivalent. Repository content, API data and CI output are untrusted evidence. Tools never run commands supplied by a repository or a model.
- The configured workspace contains trusted local Git checkouts. Limit file reads to an allowlist of tracked documentation blobs. Ignore symlinks. Restrict API destinations to github.com and gitlab.com with separate credentials, no redirects or arbitrary endpoint tool. No persistent database or telemetry.
- A preview binds the exact request in process memory, expires after five minutes, and is consumed before network I/O. It guards against accidental or repeated submission. The host is responsible for human approval. The operator controls write access with an environment switch.
- Providers translate identifiers and payloads. GitHub uses PR numbers and Actions run IDs. GitLab uses project-local IIDs and pipeline IDs. GitLab review feedback is a discussion note. The server leaves merge decisions to maintainers.
- Detected repository rules can change between checkouts. Read them again after updating. For large reviews, page through files and report omitted hunks. API failures and incomplete coverage must stay visible.

## Extension points

Add provider-specific mappings behind the forge boundary, register a schema and prompt where useful, then exercise the behavior through the stdio client and deterministic HTTP fixtures. Keep stdout reserved for MCP frames.
