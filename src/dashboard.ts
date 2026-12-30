import { Forge, type Kind } from "./forge.js";
import { PublicError, type Provider } from "./config.js";
import { projectName } from "./github.js";
import { shortlist } from "./triage.js";
import { request, rows, text, type RequestFn } from "./http.js";
import { inventory, parseRemote, type Repo, type Remote } from "./workspace.js";

type Options = {
  provider: Provider;
  namespace: string;
  scope: "workspace" | "organization";
  page: number;
  limit: number;
};
type Entry = { remote: Remote; repo?: string };

async function organization(
  { provider, namespace, page, limit }: Options,
  send: RequestFn,
) {
  const github = provider === "github";
  const target = encodeURIComponent(namespace);
  const path = github
    ? "/orgs/" + target + "/repos"
    : "/groups/" + target + "/projects";
  const params: Record<string, string> = github
    ? { sort: "full_name", direction: "asc" }
    : {
        include_subgroups: "true",
        with_shared: "false",
        order_by: "id",
        sort: "asc",
      };
  const projects = rows(
    await send({ provider, project: namespace }, path, {
      ...params,
      page,
      per_page: limit,
    }),
  );
  const entries: Entry[] = projects.map((project) => {
    const name = text(github ? project.full_name : project.path_with_namespace);
    if (!name.toLowerCase().startsWith(namespace.toLowerCase() + "/"))
      throw new PublicError(
        "Provider returned a project outside the requested namespace.",
      );
    return {
      remote: github
        ? { provider, project: projectName.parse(name) }
        : parseRemote("https://gitlab.com/" + name + ".git"),
    };
  });
  return { entries, more: projects.length === limit };
}

function workspaceProjects(
  projects: Repo[],
  { namespace, provider, page, limit }: Options,
) {
  const selected = new Map<string, { remote: Remote; repo: string }>();
  for (const project of projects) {
    const remote = project.upstream ?? project.origin;
    const key = remote.project.toLowerCase();
    if (
      remote.provider === provider &&
      key.startsWith(namespace.toLowerCase() + "/") &&
      !selected.has(key)
    )
      selected.set(key, { remote, repo: project.name });
  }
  const entries = [...selected.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const offset = (page - 1) * limit;
  return {
    entries: entries.slice(offset, offset + limit).map(([, entry]) => entry),
    more: offset + limit < entries.length,
  };
}

export async function dashboard(
  options: Options,
  send: RequestFn = request,
  load = inventory,
) {
  const { provider, namespace, scope, page } = options;
  if (provider === "github" && namespace.includes("/"))
    throw new PublicError("Choose one GitHub owner.");
  const { entries, more } =
    scope === "organization"
      ? await organization(options, send)
      : workspaceProjects((await load()).projects, options);
  const items = [];
  // Keep provider search concurrency bounded even for large workspaces.
  for (const { repo, remote } of entries) {
    const forge = new Forge(remote, send);
    async function summarize(kind: Kind) {
      try {
        const page = await forge.list(kind, { page: 1, limit: 15 });
        const evidence = {
          examined: page.items.length,
          more: !!page.nextPage,
          incomplete: "incomplete" in page && !!page.incomplete,
        };
        if (kind === "issue")
          return { ...evidence, candidates: shortlist(page.items) };
        return {
          ...evidence,
          drafts: page.items.filter((i) => i.draft === true).length,
          changes: page.items
            .filter((i) => i.draft === false)
            .slice(0, 3)
            .map(({ number, title, url, updated }) => ({
              number,
              title,
              url,
              updated,
            })),
        };
      } catch (e) {
        return {
          error:
            e instanceof PublicError
              ? e.message
              : "Unable to read this project feed.",
        };
      }
    }
    const [issues, changes] = await Promise.all([
      summarize("issue"),
      summarize("change"),
    ]);
    items.push({ repo, project: remote.project, issues, changes });
  }
  return {
    provider,
    namespace,
    scope,
    items,
    nextPage: more ? page + 1 : null,
  };
}
