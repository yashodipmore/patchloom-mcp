import ignore from "ignore";
import { PublicError, type Provider } from "./config.js";
import { branchImpact, impactPaths } from "./impact.js";
import { git, type Repo } from "./workspace.js";

type Match = { line: number; section: string; owners: string[] };

// Keep one winner per section. GitHub has only the unnamed section.
export function matchOwners(provider: Provider, text: string, paths: string[]) {
  const winners = paths.map(() => new Map<string, Match>());
  let section = "",
    defaults: string[] = [];
  const skippedLines: number[] = [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 5000)
    throw new PublicError(
      "CODEOWNERS exceeds 5,000 lines. Inspect the target manually.",
    );
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    const content = raw.replace(/(?:^|\s)#.*$/, "").trim();
    if (!content) continue;
    const header =
      provider === "gitlab" &&
      /^\^?\[([^\]]+)\](?:\[\d+\])?(?:\s+(.*))?$/.exec(content);
    if (header) {
      section = header[1]!.toLowerCase();
      defaults = header[2]?.split(/\s+/) ?? [];
      continue;
    }
    const [pattern, ...explicit] = content.split(/\s+/);
    const owners = explicit.length ? explicit : defaults;
    if (
      !pattern ||
      /[!\[\]\\]/.test(pattern) ||
      pattern.length > 300 ||
      owners.some((o) => !/^@[\w.-]+(?:\/[\w.-]+)*$/.test(o))
    ) {
      skippedLines.push(line);
      continue;
    }
    const matcher = ignore({ ignorecase: false }).add(pattern);
    for (const [i, path] of paths.entries()) {
      if (!matcher.ignores(path)) continue;
      // docs/* selects immediate children, unlike docs/ or docs/**.
      if (
        pattern.endsWith("/*") &&
        !pattern.includes("**") &&
        path.split("/").length !== pattern.replace(/^\//, "").split("/").length
      )
        continue;
      winners[i]!.set(section, { line, section, owners });
    }
  }
  const matches = paths.map((path, i) => ({
    path,
    rules: [...winners[i]!.values()],
  }));
  return {
    matches,
    reviewers: [
      ...new Set(matches.flatMap((m) => m.rules.flatMap((r) => r.owners))),
    ],
    skippedLines,
  };
}

export async function reviewerSuggestions(
  repo: Repo,
  base: string | undefined,
  offset: number,
  limit: number,
) {
  const impact = await branchImpact(repo, base, offset, limit);
  const { head, baseSha, nextOffset, total } = impact;
  const provider = (
    impact.base.startsWith("upstream/") ? repo.upstream : repo.origin
  )?.provider;
  if (!provider) throw new PublicError("Choose a configured remote.");
  const order =
    provider === "github"
      ? [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]
      : ["CODEOWNERS", "docs/CODEOWNERS", ".gitlab/CODEOWNERS"];
  const entries = (
    await git(repo.name, "ls-tree", "-l", baseSha, "--", ...order)
  ).split("\n");
  const source = order.find((path) =>
    entries.some((e) => e.endsWith("\t" + path)),
  );
  if (!source)
    throw new PublicError(
      "No CODEOWNERS file on the selected target. Check contribution guides for reviewer guidance.",
    );
  const entry = entries.find((e) => e.endsWith("\t" + source))!;
  const blob = /^100(?:644|755) blob ([a-f0-9]+)\s+(\d+)\t/.exec(entry);
  if (!blob || Number(blob[2]) > 1024 * 1024)
    throw new PublicError("Expected a regular CODEOWNERS file up to 1 MiB.");
  const text = await git(repo.name, "cat-file", "blob", blob[1]!);
  return {
    base: impact.base,
    baseSha,
    head,
    source,
    total,
    nextOffset,
    ...matchOwners(provider, text, impactPaths(impact)),
  };
}
