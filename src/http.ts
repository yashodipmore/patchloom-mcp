import { credential, PublicError } from "./config.js";
import type { Remote } from "./workspace.js";
import { z } from "zod";

const record = z.record(z.string(), z.unknown());
export type Row = z.infer<typeof record>;
export const rows = (value: unknown) => record.array().parse(value);
export const row = (value: unknown) => record.parse(value);
export const text = (value: unknown) => z.string().parse(value);
export const integer = (value: unknown) =>
  z.number().int().positive().parse(value);
export type RequestFn = (
  remote: Remote,
  path: string,
  query?: Record<string, string | number>,
  body?: Row,
  method?: "POST" | "PUT" | "DELETE" | "PATCH",
) => Promise<unknown>;

export function prefix(remote: Remote) {
  return remote.provider === "github"
    ? "/repos/" + remote.project
    : "/projects/" + encodeURIComponent(remote.project);
}

export const request: RequestFn = async (
  remote,
  path,
  query = {},
  body,
  method,
) => {
  const github = remote.provider === "github";
  const base = github ? "https://api.github.com" : "https://gitlab.com/api/v4";
  const url = new URL(base + path);
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, String(value));
  const token = await credential(remote.provider);
  if ((body || method) && !token)
    throw new PublicError(
      "Set a provider token or configure GitHub CLI before publishing.",
    );
  const headers: Record<string, string> = {
    "User-Agent": "patchloom-mcp",
    Accept: "application/json",
  };
  if (token) {
    if (github) headers.Authorization = "Bearer " + token;
    else headers["PRIVATE-TOKEN"] = token;
  }
  if (body) headers["Content-Type"] = "application/json";
  try {
    const response = await fetch(url, {
      headers,
      method: method ?? (body ? "POST" : "GET"),
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(18000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const retryAfter = response.headers.get("retry-after");
      const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
      if (
        response.status === 429 ||
        (response.status === 403 && (exhausted || retryAfter))
      ) {
        const reset = Number(response.headers.get("x-ratelimit-reset"));
        const seconds =
          Number(retryAfter) || Math.ceil(reset - Date.now() / 1000);
        const hint =
          Number.isFinite(seconds) && seconds > 0
            ? "Retry in " + seconds + " seconds."
            : "Try again later.";
        throw new PublicError(
          remote.provider +
            " HTTP " +
            response.status +
            ". Rate limit reached. " +
            hint,
        );
      }
      const hints: Record<number, string> = {
        401: "Check credentials.",
        403: "Check permissions and rate limits.",
        404: "Check project, branch, number and access.",
        405: "Check mergeability and branch rules.",
        409: "Check the latest revision and repository state.",
        422: "Check fields, existing requests and branch differences.",
      };
      throw new PublicError(
        remote.provider +
          " HTTP " +
          response.status +
          ". " +
          (hints[response.status] || "Provider request failed."),
      );
    }
    if (
      method &&
      (response.status === 204 || (response.status === 201 && !response.body))
    )
      return {};
    if (!response.body) throw new PublicError("Provider returned no data.");
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 8 * 1024 * 1024)
        throw new PublicError("Response too large. Request a smaller page.");
      chunks.push(Buffer.from(chunk));
    }
    if (!length && method && response.status === 201) return {};
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw new PublicError(
      "Provider unavailable, timed out or returned invalid data.",
    );
  }
};
