import { postgresStore } from "../db/postgres-store";
import { workspaceApi } from "./workspace-api";

export function handleWorkspaceRequest(request: Request) {
  return workspaceApi(request, postgresStore(), process.env.WORKSPACE_KEY);
}
