# Contributing to Patchloom

A good first contribution starts with a workflow you tried. Tell us which checkout, provider and tool you used, what you expected and what happened. A small reproduction is especially helpful when GitHub and GitLab behave differently.

## Set up a development checkout

Fork the repository, clone your fork and enter the project directory. Use Node.js 22.13 or newer and Git with `--no-lazy-fetch` support.

```sh
git remote add upstream https://github.com/yashodipmore/patchloom-mcp.git
git fetch upstream main
git switch -c fix/describe-the-change upstream/main
npm ci
npm test
```

The tests create temporary repositories and simulate provider requests. They run without credentials. For interactive testing, use the [quickstart](README.md#quickstart) and a workspace of trusted test repositories. Keep publishing disabled while checking previews.

## Find the right code

| Change                                | Start here                                                  |
| ------------------------------------- | ----------------------------------------------------------- |
| Tool registration and schemas         | [src/server.ts](src/server.ts)                                |
| Specialist agents and handoffs        | [src/orchestrator.ts](src/orchestrator.ts)                  |
| Prompts and resource text             | [src/playbook.ts](src/playbook.ts)                          |
| Git discovery and project rules       | [src/workspace.ts](src/workspace.ts)                        |
| API requests and response mapping     | [src/http.ts](src/http.ts) and [src/forge.ts](src/forge.ts) |
| Submission previews and confirmations | [src/publish.ts](src/publish.ts)                            |

For a new tool, include a short description and input and output schemas. Cover the normal path and an error case. If the tool writes to a provider, route it through the preview flow and test the destination with a fake request function. Reserve stdout for MCP messages.

## Submit a pull request

1. Keep the change focused. Link a related issue or explain the use case in the PR.
2. Add a regression test when fixing a bug. Include sanitized fixtures for provider-specific behavior.
3. Run the same checks as CI.

   ```sh
   npm run format:check
   npm test
   ```

4. Push the branch to your fork and open a PR against `main`. Describe what you verified and any remaining limitations. Update the README for user-visible changes.

Use [private reporting](SECURITY.md) for suspected security issues. Remove tokens, personal paths and private repository details from examples and logs.
