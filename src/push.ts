import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { credential, PublicError, workspace } from "./config.js";

const exec = promisify(execFile);

// Use only committed objects from the checkout. Its config, hooks, remote
// rewrites, credential helpers and configured push refspecs must not run.
export async function pushCommit(
  repo: string,
  project: string,
  branch: string,
  sha: string,
) {
  const token = await credential("github");
  if (!token) throw new PublicError("GitHub authentication required.");
  const temp = await mkdtemp(join(tmpdir(), "patchloom-push-"));
  const env = {
    PATH: process.env.PATH,
    LANG: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "https",
  };
  try {
    await exec("git", ["init", "--bare", "--template=", temp], {
      env,
      timeout: 10000,
    });
    await exec(
      "git",
      [
        "-C",
        temp,
        "-c",
        "http.followRedirects=false",
        "-c",
        "core.hooksPath=/dev/null",
        "--config-env=http.https://github.com/.extraHeader=PATCHLOOM_AUTH",
        "push",
        "--no-follow-tags",
        "--recurse-submodules=no",
        "https://github.com/" + project + ".git",
        sha + ":refs/heads/" + branch,
      ],
      {
        env: {
          ...env,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(
            join(workspace, repo, ".git", "objects"),
          ),
          PATCHLOOM_AUTH:
            "Authorization: Basic " +
            Buffer.from("x-access-token:" + token).toString("base64"),
        },
        timeout: 120000,
      },
    );
  } catch {
    throw new PublicError(
      "Git push failed or timed out. Check origin, branch protection, permissions and fast-forward history.",
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
