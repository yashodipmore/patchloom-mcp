import { Forge } from "./forge.js";
import { PublicError } from "./config.js";

export async function validateRegression(
  forge: Forge,
  args: {
    beforeRun: number;
    afterRun: number;
    beforeSha: string;
    afterSha: string;
    job: string;
  },
) {
  if (args.beforeSha === args.afterSha || args.beforeRun === args.afterRun)
    throw new PublicError(
      "Choose distinct baseline and candidate revisions and runs.",
    );
  async function check(id: number, sha: string) {
    const matches = [];
    let workflow: unknown;
    for (let page = 1; page <= 5; page++) {
      const result = await forge.jobs(id, { page, limit: 50 });
      if (result.run.sha !== sha || result.run.id !== id)
        throw new PublicError("CI revision or run ID mismatch.");
      workflow = result.run.workflow;
      matches.push(...result.items.filter((item) => item.name === args.job));
      if (!result.nextPage) break;
      if (page === 5)
        throw new PublicError("Job list exceeds the 250-job validation limit.");
    }
    if (matches.length !== 1)
      throw new PublicError("Select a unique job name present in both runs.");
    const job = matches[0]!;
    return {
      id,
      sha,
      workflow,
      stage: job.stage,
      result: job.result,
      url: job.url,
      allowedFailure: job.allowedFailure,
      failedSteps: job.failedSteps,
    };
  }
  const [before, after] = await Promise.all([
    check(args.beforeRun, args.beforeSha),
    check(args.afterRun, args.afterSha),
  ]);
  if (before.workflow !== after.workflow || before.stage !== after.stage)
    throw new PublicError("Compare runs of the same workflow and stage.");
  const failed = (value: unknown) => value === "failed" || value === "failure";
  let verdict = "inconclusive";
  if (!before.allowedFailure && !after.allowedFailure) {
    if (failed(before.result) && after.result === "success")
      verdict = "fail-to-pass";
    else if (before.result === "success" && failed(after.result))
      verdict = "regression";
    else if (failed(before.result) && failed(after.result))
      verdict = "still-failing";
    else if (before.result === "success" && after.result === "success")
      verdict = "both-passed";
  }
  return {
    project: forge.remote.project,
    sha: args.afterSha,
    job: args.job,
    before,
    after,
    verdict,
    scope:
      "Job outcomes only. Inspect logs to confirm the regression test ran on both revisions.",
  };
}
