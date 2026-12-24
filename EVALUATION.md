# Patchloom field evaluation

23 December 2026 · baseline `c4e1f7a` · Node.js 26.15.1

**Use Patchloom for a first pass on issues, CI and contribution rules. Keep a contributor in charge of the decision to start work and the final review.** It reduced the number of calls a client had to coordinate. The strongest quality improvements came from finding the actual failed step and relevant local tests. We have no evidence yet that this translates into faster merges.

## What changed on the same ten GitHub PR revisions

| Check | Baseline | Updated |
| --- | ---: | ---: |
| PRs where an action-required run was reported as a failed run | 5 | 0 |
| PRs with a GitHub Actions `failure` where the review identified the failing run | 1 of 2 | 2 of 2 |
| Eligible changed tests included in local examples | 0 of 10 | 10 of 10 |
| Median warm local preparation, 20 calls per version | 178.5 ms | 92 ms |

Eligible tests appeared in the first five diff paths, matched Patchloom's filename patterns and existed in the local checkout. Seven PRs had such tests. This measures retrieval only. It excludes new files absent locally and says nothing about whether a test catches a defect. Preparation used three passes over ten checkouts in one session per build, discarding the first pass. The update caches committed tree metadata and reads working tree state live.

- **CI.** On [n8n PR 48590](https://github.com/n8n-io/n8n/pull/48590), the [typecheck failure](https://github.com/n8n-io/n8n/actions/runs/51304314490) was the nineteenth run on `8be140f5`. The old window stopped at five. The updated review located the step “Set up Node.js and run type checks”. On [Open WebUI PR 37054](https://github.com/open-webui/open-webui/pull/37054), it surfaced [“Ensure working tree is clean”](https://github.com/open-webui/open-webui/actions/runs/51308282004). Both require logs to establish the cause. Firecrawl also had a separate startup failure.
- **Issue ownership.** All ten original top picks were open with empty assignee fields. [n8n issue 17758](https://github.com/n8n-io/n8n/issues/17758) carried `status:team-assigned`. Discovery now excludes that label and planning flags it. The policy agent also found the [permission instruction on line 582](https://github.com/n8n-io/n8n/blob/5e3976debbabe9804c41b51464097160f0f17fd5/CONTRIBUTING.md#L582).
- **Duplicate work.** Five original picks had open PR cross-references in the first 100 timeline events. The original overlap search warned on all five but surfaced just 13 of 19 linked PRs. It returns up to five matches. A reference does not establish that a PR solves the issue.
- **Readiness.** Nine forks had a known default branch. The LangChain checkout was on `master` with no local `origin/HEAD`. Preparation now asks for branch verification before recommending a preview.

## Does orchestration save work?

For each issue, a real MCP client called the planner and separately fetched guides, patterns, issue details, five comments and five related changes. Independent tools ran in parallel. The order of the two approaches alternated between repositories. Guide reads used the first page of root AGENTS.md and CONTRIBUTING.md and .github/CONTRIBUTING.md where present. The planner selects excerpts and adds recommendations, so the outputs differ.

| Ten issue plans | Separate tools | Orchestrated |
| --- | ---: | ---: |
| MCP calls | 66 | 10 |
| Serialized structured content, bytes | 247,791 | 149,832 |
| Median elapsed per issue | 1,010 ms | 1,024.5 ms |
| Median on a second live pass | 750 ms | 785 ms |

The first complete run used 85% fewer client calls and returned 40% fewer bytes overall. Two plans were larger than the separate results. The second pass returned 247,169 and 149,092 bytes respectively. Neither pass demonstrated a speedup for online planning. Timings include network variability and client overhead. The first harness also recorded responses to disk. These counts do not measure HTTP requests, model tokens, cost or contributor time. An earlier incomplete run stopped on HTTP 403 and was excluded. Rate-limit responses now include a retry hint when available.

## Coverage and limits

The official MCP SDK connected over stdio with writes disabled. All four missions ran against ten GitHub checkouts. Each issue was the baseline discovery leader. PRs were sampled independently from recent open changes, preferring non-draft user submissions. The issue and PR for a repository need not be related. GitHub API checks compared assignees, timelines and runs by head SHA. Local tracked paths provided the test reference set. The small sample was used to tune the implementation, so it cannot establish accuracy on unseen projects.

The ten original PR heads in the command order below were `9bd114ec`, `697f55b8`, `2dd07852`, `7d77e9e8`, `8be140f5`, `fc043e7f`, `211308d8`, `a03a4a6c`, `197b7946` and `32f85307`. On a later pass, n8n moved to `7d9fa9ac` with eight successes and eleven skips. OpenClaw moved to `e654e7f2` with six failed runs, the [first of which](https://github.com/openclaw/openclaw/actions/runs/51343359881) exposed zero jobs. The server correctly warned about missing job evidence. Seven of the ten later reviews reported partial diff coverage.

On GitLab CLI, discovery and preparation worked. [Issue 8898](https://gitlab.com/gitlab-org/cli/-/issues/8898) and [MR 4833](https://gitlab.com/gitlab-org/cli/-/merge_requests/4833) returned partial results because the notes endpoint returned HTTP 401 without a token. Authenticated GitLab coverage remains unverified.

The original live smoke test exercised all 17 tools available at the time, five prompts and the playbook. All four previews were non-publishing. A synthetic publish attempt was rejected locally. Automated fixtures covered write semantics and optional sampling, including a declined request. No live model was evaluated, no external project code was executed and no upstream content was posted.

On 24 December 2026, a separate read-only check exercised three authenticated GitHub reads and eleven additional write previews. It used a real MCP client with publishing disabled. Automated tests simulated GitHub mutations and exercised a push to a temporary local bare repository. Live GitHub writes and account-specific permissions remain unverified.

## Repeat the read-only comparison

From the project directory, configure the workspace and credentials as described in the [README](README.md). Use direct checkout names followed by the issue and PR numbers. Run one case or all available cases. The script builds on the local server and makes live API reads.

```sh
npm test
node scripts/evaluate.mjs \
  firecrawl:6577:6598 hermes-agent:8512:175133 kubernetes:145215:145291 \
  langchain:34130:42597 n8n:17758:48590 ollama:20655:20842 \
  open-webui:37042:37054 openclaw:231216:231220 opencode:72942:75593 \
  tensorflow:58424:131626
```

The script emits one JSON line per case with call counts, elapsed milliseconds, bytes, current review and local SHAs, changed test matches and CI coverage. It compares current planning modes and checks current PR heads. It does not recreate historic provider state. Compare matching SHAs before interpreting changes. Report missing evidence separately.

## What to build and measure next

1. **Prevent duplicate effort.** Check recent claims, linked changes and maintainer replies beyond the first page. Recheck ownership before starting a patch. Measure missed active claims on a fresh set of issues.
2. **Improve large reviews.** Follow additional diff pages and inspect more failed workflows within a configurable request budget. Report inspected versus total files and jobs. The current first pass covers five files, 30 runs and ten jobs on one failed run.
3. **Test contributor outcomes.** Use unseen issues with known fixes and reproducible failures. Compare the same model and time budget with and without orchestration in isolated checkouts. Record time to a failing test, successful fixes, incorrect review findings and human corrections. Track maintainer feedback and merge outcomes only on approved real submissions.
