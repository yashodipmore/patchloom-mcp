import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { PublicError, workspace, type Provider } from "./config.js";

export type Remote = { provider: Provider; project: string };
export type Repo = {
  name: string;
  origin: Remote;
  upstream?: Remote;
  branch: string;
  defaultBranch?: string;
};
export const repoName = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,149}$/;

export function parseRemote(url: string): Remote {
  const match =
    /^(?:git@|ssh:\/\/git@|https:\/\/)(github|gitlab)\.com[/:]([\w./-]+)$/.exec(
      url,
    );
  if (!match)
    throw new PublicError(
      "Expected an SSH or HTTPS GitHub.com or GitLab.com project.",
    );
  const provider = match[1] as Provider;
  const project = match[2]!.replace(/\.git$/, "");
  const parts = project.split("/");
  if (
    parts.length < 2 ||
    (provider === "github" && parts.length !== 2) ||
    parts.some((part) => !repoName.test(part))
  )
    throw new PublicError("Invalid project path.");
  return { provider, project };
}

async function git(name: string, ...args: string[]) {
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      [
        "--no-lazy-fetch",
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-C",
        join(workspace, name),
        ...args,
      ],
      {
        env: {
          PATH: process.env.PATH,
          LANG: "C",
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_ALLOW_PROTOCOL: "",
        },
        timeout: 15000,
        maxBuffer: 12 * 1024 * 1024,
      },
    );
    return stdout.trimEnd();
  } catch {
    throw new PublicError(
      "Local Git read failed. Check branch, checkout and available objects.",
    );
  }
}

export async function repository(name: string): Promise<Repo> {
  if (
    !repoName.test(name) ||
    !(await lstat(join(workspace, name)).then(
      (stat) => stat.isDirectory(),
      () => false,
    )) ||
    !(await lstat(join(workspace, name, ".git")).then(
      (stat) => stat.isDirectory(),
      () => false,
    ))
  )
    throw new PublicError("Choose a direct Git checkout from workspace_list.");
  const [remotes, branch, defaultRef] = await Promise.all([
    git(name, "remote"),
    git(name, "branch", "--show-current"),
    git(name, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(
      () => "",
    ),
  ]);
  const remote = async (key: string) =>
    parseRemote(
      await git(name, "config", "--local", "--get", "remote." + key + ".url"),
    );
  const origin = await remote("origin");
  const upstream = remotes.split("\n").includes("upstream")
    ? await remote("upstream")
    : undefined;
  return {
    name,
    origin,
    upstream,
    branch: branch || "(detached)",
    defaultBranch: defaultRef.replace(/^origin\//, "") || undefined,
  };
}

export async function inventory() {
  const entries = await readdir(workspace, { withFileTypes: true });
  const projects: Repo[] = [];
  const skipped: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !repoName.test(entry.name)) continue;
    try {
      projects.push(await repository(entry.name));
    } catch {
      skipped.push(entry.name);
    }
  }
  return { projects, skipped };
}

const guide =
  /^(?:(?:docs\/|\.github\/)?(?:contributing(?:\.[\w-]+)?|code_of_conduct|codeowners|security|governance|contributor_license_agreement|pull_request_template|issue_template|support|owners|agents|readme)(?:\.md|\.rst|\.txt)?|\.github\/(?:issue_template|pull_request_template)\/[\w.-]+\.(?:md|ya?ml)|\.gitlab\/(?:merge_request_templates|issue_templates)\/[\w.-]+\.md|[\w./-]+\/agents\.md)$/i;
async function guideIndex(repo: Repo) {
  const sha = await git(repo.name, "rev-parse", "HEAD");
  const tree = await git(repo.name, "ls-tree", "-rz", "-l", sha);
  const files = tree.split("\0").flatMap((line) => {
    const match = /^100(?:644|755) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/.exec(line);
    if (!match || !guide.test(match[3]!)) return [];
    return [{ path: match[3]!, size: Number(match[2]), oid: match[1]! }];
  });
  return { sha, files };
}
export async function guides(repo: Repo, path?: string, offset = 0) {
  const { sha, files } = await guideIndex(repo);
  if (!path)
    return { sha, files: files.map(({ path, size }) => ({ path, size })) };
  const file = files.find((item) => item.path === path);
  if (!file || file.size > 1024 * 1024)
    throw new PublicError("Choose a listed guide under 1 MiB.");
  const body = await git(repo.name, "cat-file", "blob", file.oid);
  const end = offset + 12000;
  return {
    sha,
    path,
    text: body.slice(offset, end),
    nextOffset: end < body.length ? end : null,
  };
}

export async function contributionRules(repo: Repo, directory: string) {
  const { sha, files } = await guideIndex(repo);
  const prefix = directory ? directory.replace(/\/$/, "") + "/" : "";
  const relevant = files.filter(
    ({ path }) =>
      /^(?:(?:docs|\.github)\/)?contributing(?:\.(?:md|rst|txt))?$/i.test(
        path,
      ) ||
      (path.endsWith("AGENTS.md") &&
        prefix.startsWith(path.slice(0, -"AGENTS.md".length))),
  );
  const selected = relevant.slice(0, 5);
  const sources = await Promise.all(
    selected.map(async ({ path, oid, size }) => {
      if (size > 1024 * 1024) return { path, skipped: "Over 1 MiB" };
      const lines = (await git(repo.name, "cat-file", "blob", oid)).split("\n");
      const matches = lines.flatMap((line, index) =>
        /\b(?:cla|dco|sign.off|assign\w*|claim|before|must|require[ds]?|test[s]?|AI|LLM|agent[s]?|pull request)\b/i.test(
          line,
        )
          ? [{ line: index + 1, text: line.trim().slice(0, 240) }]
          : [],
      );
      return {
        path,
        excerpts: matches.slice(0, 6),
        matchingLines: matches.length,
      };
    }),
  );
  return {
    sha,
    sources,
    remaining: relevant.slice(selected.length).map((file) => file.path),
    templates: files
      .filter((file) => /template/i.test(file.path))
      .map((file) => file.path)
      .slice(0, 12),
  };
}

export async function preflight(repo: Repo) {
  const [status, history, head] = await Promise.all([
    git(
      repo.name,
      "status",
      "--porcelain=v1",
      "--branch",
      "--untracked-files=normal",
    ),
    git(repo.name, "log", "-8", "--format=%s"),
    git(repo.name, "rev-parse", "HEAD"),
  ]);
  const [tracking, ...changes] = status.split("\n");
  return {
    head,
    tracking,
    clean: !changes.length,
    changes: changes.slice(0, 100),
    total: changes.length,
    onDefaultBranch: repo.defaultBranch
      ? repo.branch === repo.defaultBranch
      : null,
    recentCommitSubjects: history.slice(0, 3000).split("\n"),
  };
}

export async function patterns(repo: Repo, directory: string) {
  const prefix = directory ? directory.replace(/\/$/, "") + "/" : "";
  const sha = await git(repo.name, "rev-parse", "HEAD");
  const files = (await git(repo.name, "ls-tree", "-rz", "--name-only", sha))
    .split("\0")
    .filter(Boolean);
  const scoped = files.filter((file) => file.startsWith(prefix));
  if (!scoped.length)
    throw new PublicError("No tracked files in that directory at HEAD.");
  const configs = scoped.filter((file) =>
    /(?:^|\/)(?:package\.json|pyproject\.toml|Makefile|Cargo\.toml|go\.mod|\.pre-commit-config\.yaml|tsconfig\.json|pom\.xml|BUILD(?:\.bazel)?|Justfile|(?:eslint|vitest|jest|prettier)\.config\.\w+|\.editorconfig|tox\.ini|pytest\.ini)$/.test(
      file,
    ),
  );
  configs.sort((a, b) => a.split("/").length - b.split("/").length);
  const tests = scoped.filter((file) =>
    /(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.(?:go|py|cc|rs)|[^/]+\.(?:spec|test)\.[cm]?[jt]sx?|[^/]+Test\.java)$/.test(
      file,
    ),
  );
  const workflows = files.filter((file) =>
    /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml)$/.test(file),
  );
  const rules = files.filter(
    (file) =>
      file === "AGENTS.md" ||
      (file.endsWith("/AGENTS.md") &&
        prefix.startsWith(file.slice(0, -"AGENTS.md".length))),
  );
  return {
    sha,
    directory,
    ancestorRules: rules,
    configFiles: configs.slice(0, 40),
    totalConfigs: configs.length,
    testExamples: tests.slice(0, 15),
    matchingTests: tests.length,
    workflows: workflows.slice(0, 60),
    totalWorkflows: workflows.length,
  };
}
