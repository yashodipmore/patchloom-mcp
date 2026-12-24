import { execFile } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const file = resolve(root, ".env");
export const settings = {
  ...(existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {}),
  ...process.env,
};
export const workspace = realpathSync(
  resolve(
    root,
    settings.PATCHLOOM_WORKSPACE ||
      (existsSync(resolve(root, ".git")) ? ".." : process.cwd()),
  ),
);
export const writable = settings.PATCHLOOM_WRITES === "true";
export type Provider = "github" | "gitlab";

export class PublicError extends Error {}

export async function credential(provider: Provider) {
  if (provider === "gitlab") return settings.GITLAB_TOKEN;
  const token = settings.GITHUB_TOKEN || settings.GH_TOKEN;
  if (token || !settings.PATCHLOOM_GH) return token;
  try {
    const { stdout } = await promisify(execFile)(
      resolve(root, settings.PATCHLOOM_GH),
      ["auth", "token", "--hostname", "github.com"],
      { timeout: 5000 },
    );
    return stdout.trim();
  } catch {
    throw new PublicError(
      "GitHub CLI authentication failed. Check PATCHLOOM_GH or set GITHUB_TOKEN.",
    );
  }
}
