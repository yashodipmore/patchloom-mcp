import { z } from "zod";
import { PublicError } from "./config.js";
import { git, type Repo } from "./workspace.js";

export const baseInput = z
  .string()
  .max(220)
  .regex(
    /^(?:origin|upstream)\/(?!.*(?:\.\.|\/\/|\/\.|\.lock(?:\/|$)))[\w-](?:[\w./-]*[\w-])?$/,
  )
  .optional()
  .describe(
    "Local remote-tracking branch, e.g. upstream/main. Defaults to upstream/HEAD when upstream exists, otherwise origin/HEAD.",
  );

const lines = z.number().int().nonnegative().nullable();
export const impactOutput = {
  base: z.string(),
  baseSha: z.string(),
  head: z.string(),
  mergeBase: z.string(),
  ahead: z.number(),
  behind: z.number(),
  total: z.number(),
  additions: z.number(),
  deletions: z.number(),
  binaryFiles: z.number(),
  files: z.array(
    z.object({
      path: z.string(),
      previousPath: z.string().optional(),
      additions: lines,
      deletions: lines,
    }),
  ),
  nextOffset: z.number().nullable(),
};

function parseStats(raw: string) {
  const fields = raw.split("\0");
  const files = [];
  for (let i = 0; i < fields.length - 1; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i]!);
    if (!match) throw new PublicError("Unexpected Git diff format.");
    // With -z, renames have an empty path and two additional NUL fields.
    const previousPath = match[3] ? undefined : fields[++i];
    const path = match[3] || fields[++i];
    if (!path) throw new PublicError("Incomplete Git diff path.");
    files.push({
      path,
      previousPath,
      additions: match[1] === "-" ? null : Number(match[1]),
      deletions: match[2] === "-" ? null : Number(match[2]),
    });
  }
  return files;
}

export async function branchImpact(
  repo: Repo,
  base = repo.upstream ? "upstream/HEAD" : "origin/HEAD",
  offset = 0,
  limit = 25,
) {
  const read = (...args: string[]) => git(repo.name, ...args);
  const [head, baseSha] = await Promise.all([
    read("rev-parse", "--verify", "HEAD^{commit}"),
    read("show-ref", "--verify", "--hash", "refs/remotes/" + base).catch(() => {
      throw new PublicError(
        "Cannot resolve " +
          base +
          ". Supply an available remote-tracking base such as upstream/main or origin/main. Patchloom does not fetch.",
      );
    }),
  ]);
  const mergeBase = await read("merge-base", "--all", baseSha, head).catch(
    () => {
      throw new PublicError(
        "Cannot find a common ancestor. Check the target branch and shallow checkout history.",
      );
    },
  );
  if (mergeBase.includes("\n"))
    throw new PublicError(
      "Multiple merge bases. Inspect the branch history manually.",
    );
  const [raw, counts] = await Promise.all([
    read(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--ignore-submodules=none",
      "--find-renames=50%",
      "-l200",
      "--numstat",
      "-z",
      mergeBase,
      head,
      "--",
    ),
    read("rev-list", "--left-right", "--count", baseSha + "..." + head, "--"),
  ]);
  const [behind, ahead] = counts.split(/\s+/).map(Number);
  if (
    behind === undefined ||
    ahead === undefined ||
    !Number.isSafeInteger(behind) ||
    !Number.isSafeInteger(ahead)
  )
    throw new PublicError("Unexpected Git revision counts.");
  const all = parseStats(raw);
  let additions = 0,
    deletions = 0,
    binaryFiles = 0;
  for (const file of all) {
    if (file.additions === null) binaryFiles++;
    additions += file.additions ?? 0;
    deletions += file.deletions ?? 0;
  }
  return {
    base,
    baseSha,
    head,
    mergeBase,
    ahead,
    behind,
    total: all.length,
    additions,
    deletions,
    binaryFiles,
    files: all.slice(offset, offset + limit),
    nextOffset: offset + limit < all.length ? offset + limit : null,
  };
}
export function impactPaths(impact: Awaited<ReturnType<typeof branchImpact>>) {
  return impact.files.flatMap(({ path, previousPath }) =>
    previousPath ? [path, previousPath] : [path],
  );
}
