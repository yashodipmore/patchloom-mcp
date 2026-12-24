import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { settings, workspace, PublicError } from "./config.js";
import type { Row } from "./http.js";

const directory = resolve(
  settings.PATCHLOOM_HISTORY_DIR ||
    join(homedir(), ".local", "state", "patchloom"),
);
const enabled = settings.PATCHLOOM_HISTORY === "true";
async function openHistory() {
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "history.db"));
  db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY,workspace TEXT,created TEXT,project TEXT,operation TEXT,number INTEGER,revision TEXT,status TEXT
 );`);
  return db;
}
export async function recordEvent(name: string, args: Row, data: Row) {
  if (
    !enabled ||
    !["orchestrate", "solve_issue", "validate_regression", "publish"].includes(
      name,
    )
  )
    return;
  const db = await openHistory();
  try {
    const reports = Array.isArray(data.reports) ? data.reports : [];
    const sha =
      data.sha ??
      reports.find((r) => r.evidence?.change?.sha)?.evidence.change.sha ??
      reports.find((r) => r.evidence?.sha)?.evidence.sha;
    const status =
      data.verdict ??
      (name === "publish"
        ? "submitted"
        : reports.some((r) => r.error)
          ? "partial"
          : "completed");
    db.prepare(
      "INSERT INTO events(workspace,created,project,operation,number,revision,status) VALUES(?,?,?,?,?,?,?)",
    ).run(
      workspace,
      new Date().toISOString(),
      String(data.project),
      String(args.mission ?? data.action ?? name),
      Number(args.id ?? data.number) || null,
      sha ? String(sha) : null,
      String(status),
    );
  } finally {
    db.close();
  }
}
export async function history(
  project: string | undefined,
  limit: number,
  before?: number,
) {
  if (!enabled)
    throw new PublicError(
      "Set PATCHLOOM_HISTORY=true and restart to record local contribution history.",
    );
  const db = await openHistory();
  try {
    const items = db
      .prepare(
        "SELECT id,created,project,operation,number,revision,status FROM events WHERE workspace=? AND (? IS NULL OR project=?) AND id<? ORDER BY id DESC LIMIT ?",
      )
      .all(
        workspace,
        project ?? null,
        project ?? null,
        before ?? Number.MAX_SAFE_INTEGER,
        limit,
      );
    return {
      items,
      nextBefore: items.length === limit ? items.at(-1)?.id : null,
    };
  } finally {
    db.close();
  }
}
