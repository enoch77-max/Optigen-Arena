import { postgresStore } from "@/db/postgres-store";
import { eyeValuesApi } from "@/lib/eye-values-api";

export const dynamic = "force-dynamic";
export const POST = (request: Request) => eyeValuesApi(request, postgresStore(), process.env.WORKSPACE_KEY);
