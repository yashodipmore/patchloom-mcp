#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { makeServer } from "./server.js";
import { startHttp } from "./transport.js";
import { settings } from "./config.js";
if (process.argv.includes("--http"))
  startHttp(
    makeServer,
    settings.PATCHLOOM_HTTP_TOKEN,
    Number(settings.PATCHLOOM_PORT ?? 3000),
  );
else serveStdio(makeServer);
