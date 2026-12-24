import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const dir = mkdtempSync(join(tmpdir(), "patchloom-bundle-"));
try {
  for (const file of ["dist", "LICENSE", "package.json", "package-lock.json"])
    cpSync(file, join(dir, file), { recursive: true });
  execFileSync("npm", ["ci", "--ignore-scripts", "--omit=dev", "--no-audit"], {
    cwd: dir,
    stdio: "inherit",
  });
  rmSync(join(dir, "package-lock.json"));
  const manifest = {
    manifest_version: "0.3",
    name: pkg.name,
    display_name: "Patchloom MCP",
    version: pkg.version,
    description: pkg.description,
    author: { name: pkg.author },
    license: pkg.license,
    repository: pkg.repository,
    compatibility: { runtimes: pkg.engines },
    server: {
      type: "node",
      entry_point: "dist/index.js",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/dist/index.js"],
        env: {
          PATCHLOOM_WORKSPACE: "${user_config.workspace}",
          PATCHLOOM_WRITES: "false",
        },
      },
    },
    user_config: {
      workspace: {
        type: "directory",
        title: "Git workspace",
        description: "Parent of trusted Git checkouts",
        required: true,
      },
    },
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  execFileSync(
    "npx",
    [
      "--yes",
      "@anthropic-ai/mcpb@2.1.2",
      "pack",
      dir,
      resolve(pkg.name + ".mcpb"),
    ],
    { stdio: "inherit" },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
