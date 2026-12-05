import { cyIdBinding, cyIdDevice, cyIdErrorResponse, CyIdError, type CyIdEnv } from "./cyid";
import type { AllowanceNotificationRoom } from "./allowance-notification-room";

export type AllowanceEnvironment = "test" | "production";
export interface AllowanceNotificationBinding {
  ALLOWANCE_NOTIFICATIONS?: DurableObjectNamespace<AllowanceNotificationRoom>;
}

interface NotificationEnv extends CyIdEnv, AllowanceNotificationBinding {
  ALLOWANCE_API_ENABLED?: string;
  SCHEMA_VERSION: string;
}

const roomName = (workspace: string, environment: AllowanceEnvironment) => JSON.stringify([workspace, environment]);

export async function handleAllowanceNotifications(request: Request, env: NotificationEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/allowance-notifications") return null;
  const reject = (status: number, code: string) => cyIdErrorResponse(new CyIdError(status, code));
  if (request.method !== "GET") return reject(405, "METHOD_NOT_ALLOWED");
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return reject(426, "WEBSOCKET_REQUIRED");
  const environment = url.searchParams.get("environment");
  if (environment !== "test" && environment !== "production") return reject(400, "INVALID_ENVIRONMENT");
  if (!env.ALLOWANCE_NOTIFICATIONS || env.ALLOWANCE_API_ENABLED !== "true" || Number(env.SCHEMA_VERSION) < 23)
    return reject(404, "ALLOWANCE_NOTIFICATIONS_UNAVAILABLE");
  try {
    const scope = cyIdBinding(env);
    const device = await cyIdDevice(request, env);
    const access = await env.IDENTITY_AUTHORITY?.invalidateCache({ workspaceId: scope.identityWorkspaceId,
      applicationId: scope.applicationId, authorities: [] }) as Record<string, unknown> | undefined;
    if (access?.workspaceId !== scope.identityWorkspaceId || access?.applicationId !== scope.applicationId ||
        access?.available !== true || !Array.isArray(access.invalidated) || access.invalidated.length !== 0)
      return reject(403, "ACCESS_DENIED");
    // Do not forward the Device credential, original URL or arbitrary headers.
    return await env.ALLOWANCE_NOTIFICATIONS.getByName(roomName(device.workspace_id, environment))
      .fetch(new Request("https://allowance-notifications.private/", { headers: { upgrade: "websocket" } }));
  } catch (error) {
    return cyIdErrorResponse(error);
  }
}

export async function notifyAllowanceChange(env: AllowanceNotificationBinding, workspace: string,
    environment: AllowanceEnvironment): Promise<void> {
  try {
    await env.ALLOWANCE_NOTIFICATIONS?.getByName(roomName(workspace, environment)).changed();
  } catch {
    // A missing notification must never change or retry a committed decision.
    console.warn("ALLOWANCE_NOTIFICATION_UNAVAILABLE");
  }
}
