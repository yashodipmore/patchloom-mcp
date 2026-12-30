# Reporting a security issue

Please [open a private vulnerability report](https://github.com/yashodipmore/patchloom-mcp/security/advisories/new) for issues involving credential disclosure, unintended publication, workspace boundaries or other security-sensitive behavior.

Include the affected commit, operating system, Node.js and Git versions, MCP client, relevant tool and a minimal reproduction using test data. Describe the expected and observed effects. Replace tokens, authorization headers and private repository content with placeholders.

For ordinary bugs, use the [public bug form](https://github.com/yashodipmore/patchloom-mcp/issues/new?template=bug.yml).

## Local trust model

Patchloom expects trusted local Git checkouts and a trusted MCP client. It reads credentials from its environment, its local `.env` or a configured GitHub CLI. Treat text from issues, diffs, templates and CI as external input.

Publishing starts disabled. If you enable it, configure the client to request explicit approval before calling `publish`. A one-time ID ties a request to a preview in the running server. Approval of the content and destination takes place in the client.

The dashboard in organization scope can read private GitHub or GitLab project metadata beyond the workspace. Exclude the `dashboard` toolset to disable it. GitHub account tools can read private repository metadata and notifications outside the checkout directory. Use a trusted client and narrowly scoped credentials. The write switch applies to all supported operations, including pushes, merges and repository deletion. Keep deletion permission off your day-to-day credential. The extra name check helps prevent targeting mistakes. A client holding the preview can supply that name, so require human approval in the client.

Review all outgoing commits before approving a push. The isolated HTTPS push skips checkout hooks and does not upload Git LFS objects. A rerun can execute workflow code and consume CI minutes. Inspect the workflow, revision and destination first.
