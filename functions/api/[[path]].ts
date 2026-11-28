import type { D1Database } from "@cloudflare/workers-types";
import { cloudStore } from "../../src/db/cloud-store";
import { workspaceApi } from "../../src/lib/workspace-api";

type Env = { DB?: D1Database; WORKSPACE_KEY?: string };

export const onRequest = ({ request, env }: { request: Request; env: Env }) =>
  workspaceApi(request, env.DB ? cloudStore(env.DB) : null, env.WORKSPACE_KEY);
