import { z } from "zod";
import { integer, type Row } from "./http.js";
import type { Forge, Kind, Page } from "./forge.js";

function words(title: string) {
  return new Set(
    (
      title
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? []
    ).filter(
      (w) =>
        ![
          "the",
          "and",
          "for",
          "with",
          "from",
          "fix",
          "bug",
          "feat",
          "in",
          "to",
          "a",
          "an",
          "of",
          "on",
        ].includes(w),
    ),
  );
}

export async function duplicates(
  forge: Forge,
  title: string,
  issue: number | undefined,
  page: Page,
  search?: string,
) {
  const wanted = words(title);
  async function scan(kind: Kind) {
    const result = await forge.list(kind, page, search);
    const matches = result.items.flatMap((item) => {
      if (
        (kind === "issue" && item.number === issue) ||
        typeof item.title !== "string"
      )
        return [];
      const tokens = words(item.title);
      const shared = [...wanted].filter((w) => tokens.has(w));
      const exact =
        item.title.trim().toLowerCase() === title.trim().toLowerCase();
      const score = exact
        ? 1
        : shared.length /
          Math.max(1, wanted.size + tokens.size - shared.length);
      if (!exact && (shared.length < 2 || score < 0.4)) return [];
      return [
        {
          kind,
          number: item.number,
          title: item.title,
          url: item.url,
          shared,
          score,
          exact,
        },
      ];
    });
    return {
      matches,
      examined: result.items.length,
      nextPage: result.nextPage,
      incomplete: "incomplete" in result && !!result.incomplete,
    };
  }
  const [issues, changes] = await Promise.all([scan("issue"), scan("change")]);
  return {
    items: [...issues.matches, ...changes.matches].sort(
      (a, b) => b.score - a.score || Number(b.exact) - Number(a.exact),
    ),
    examined: issues.examined + changes.examined,
    nextPage: issues.nextPage ?? changes.nextPage,
    incomplete: issues.incomplete || changes.incomplete,
  };
}

export function diagnose(job: Row) {
  const result = String(job.result);
  if (["cancelled", "canceled"].includes(result))
    return {
      category: "cancelled",
      next: "Check whether a newer run superseded this job.",
    };
  if (
    ![
      "failure",
      "failed",
      "timed_out",
      "startup_failure",
      "action_required",
    ].includes(result)
  )
    return;
  const reason = String(job.reason ?? result);
  if (result === "action_required")
    return {
      category: "approval",
      next: "Check the run for a pending approval or prerequisite.",
    };
  if (result === "startup_failure")
    return {
      category: "startup",
      next: "Inspect workflow syntax and trigger configuration.",
    };
  if (reason === "stuck_or_timeout_failure")
    return {
      category: "stuck-or-timeout",
      next: "Check runner assignment and execution duration to distinguish queue delays from timeouts.",
    };
  if (
    /timeout|timed_out/.test(reason) ||
    (Array.isArray(job.failedSteps) &&
      job.failedSteps.some((step) => step.result === "timed_out"))
  )
    return {
      category: "timeout",
      next: "Compare step duration against the job timeout and previous successful run.",
    };
  if (
    ["runner_system_failure", "scheduler_failure", "api_failure"].includes(
      reason,
    )
  )
    return {
      category: "infrastructure",
      next: "Inspect runner availability and provider status before retrying.",
    };
  const step = Array.isArray(job.failedSteps)
    ? job.failedSteps.find(
        (s) => s.result === "failure" || s.result === "timed_out",
      )
    : undefined;
  return {
    category: reason === "script_failure" ? "script" : "failure",
    next: step
      ? "Inspect the first failed step log and reproduce its command on the same SHA."
      : "Find the first error in the job log and reproduce on the same SHA.",
  };
}

export function ownershipLabel(labels: string[]) {
  return labels.find((label) =>
    /(?:^|[:/\s])(?:team[-_ ]assigned|assigned|in[-_ ]progress|claimed|actively working)(?:$|[:/\s])/i.test(
      label,
    ),
  );
}
export function shortlist(items: Row[]) {
  return items
    .flatMap((issue) => {
      const labels = z
        .array(z.string())
        .parse(issue.labels)
        .map((label) => label.toLowerCase());
      if (
        !Array.isArray(issue.assigned) ||
        issue.assigned.length ||
        ownershipLabel(labels) ||
        labels.some((label) =>
          /\b(?:duplicate|wontfix|won't fix|blocked|invalid)\b/.test(label),
        )
      )
        return [];
      const signals: string[] = [];
      let score = 0;
      if (
        labels.some((l) =>
          /help wanted|accepting pr|community contribution/.test(l),
        )
      ) {
        score += 4;
        signals.push("Contribution requested");
      }
      if (
        labels.some((l) =>
          /regression|critical|high priority|priority: high/.test(l),
        )
      ) {
        score += 3;
        signals.push("Regression or high priority");
      }
      if (labels.some((l) => /good first issue|beginner/.test(l))) {
        score += 2;
        signals.push("Beginner friendly");
      }
      if (labels.some((l) => /bug/.test(l))) {
        score++;
        signals.push("Bug");
      }
      if (typeof issue.upvotes === "number" && issue.upvotes > 0) {
        score += Math.min(3, Math.ceil(Math.log2(issue.upvotes + 1)));
        signals.push(issue.upvotes + " upvotes");
      }
      return [
        {
          number: integer(issue.number),
          title: issue.title,
          url: issue.url,
          score,
          signals,
        },
      ];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}
