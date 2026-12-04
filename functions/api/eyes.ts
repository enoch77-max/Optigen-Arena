import type { D1Database } from "@cloudflare/workers-types";
import { cloudStore } from "../../src/db/cloud-store";
import { eyeValuesApi } from "../../src/lib/eye-values-api";

type Env = { DB?: D1Database; WORKSPACE_KEY?: string };

// Cloudflare Pages prefers this exact route over the [[path]] catch-all, so only /api/eyes
// lands here; every other /api/* request keeps going to functions/api/[[path]].ts unchanged.
export const onRequest = ({ request, env }: { request: Request; env: Env }) =>
  eyeValuesApi(request, env.DB ? cloudStore(env.DB) : null, env.WORKSPACE_KEY);
