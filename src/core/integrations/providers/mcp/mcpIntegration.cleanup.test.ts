import { afterEach, expect, it } from "vitest";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import { closeOpened, opened, serviceIn } from "../../../../../tests/helpers/mcpIntegrationHome";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { McpServerStore, McpSignInStore } from "./store";

// docs/secrets.md, App services: an interrupted setup can leave sign-ins and program
// keys behind. Reading a reference from the sign-in file never grants program cleanup.
afterEach(closeOpened);

it("retires an orphan sign-in without erasing a live program key or another service's header", async () => {
  const root = scratchDir("mcp-cleanup-");
  const secrets = integrationKeys();
  const key = await secrets.keys.keepHidden({
    label: "Notes: API_KEY",
    value: Buffer.from("invented-notes-key"),
    forProgram: true,
  });
  const clientKey = await secrets.keys.keepHidden({
    label: "Reporting header",
    value: Buffer.from("invented-report-header"),
    consumer: "usage-report",
  });
  const shared = await secrets.keys.keepHidden({
    label: "Notes sign-in app",
    value: Buffer.from("invented-client-secret"),
    consumer: "mcp-sign-in",
  });
  if (!key || !clientKey || !shared) throw new Error("Missing test keys.");
  const before = await secrets.entries();
  const unused = await secrets.keys.keepHidden({
    label: "Draft: API_KEY",
    value: Buffer.from("invented-draft-key"),
    forProgram: true,
  });
  expect(unused).toBeDefined();
  const orphan = await secrets.keys.keepHidden({
    label: "Old sign-in",
    value: Buffer.from("invented-refresh"),
    consumer: "mcp-sign-in",
  });
  expect(orphan).toBeDefined();
  new McpServerStore(root).write([
    {
      id: "mcp-online",
      name: "Online notes",
      runs: "https://notes.example.com/mcp",
      health: "ok",
      tools: [],
      resources: [],
      subscribe: false,
    },
    {
      id: "mcp-notes",
      name: "Notes",
      runs: `API_KEY={secret:${key}} notes`,
      health: "ok",
      tools: [],
      resources: [],
      subscribe: false,
    },
  ]);
  const signIns = new McpSignInStore(root);
  const active = {
    id: "mcp-online",
    issuer: "https://notes.example.com",
    token: "https://notes.example.com/token",
    clientId: "notes-client",
    clientAuth: "client_secret_post" as const,
    clientKey: shared,
    signedInAt: Date.UTC(2026, 9, 22),
  };
  signIns.write([
    active,
    { ...active, id: "mcp-removed", key, clientKey },
    { ...active, id: "mcp-interrupted", key: orphan },
  ]);
  const home = serviceIn(root, secrets.restart());
  opened.push(home);
  await home.binding.moveKeys();
  expect(signIns.read()).toEqual([active]);
  expect(await secrets.entries()).toEqual(before);
});
