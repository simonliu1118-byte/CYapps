import { isCoreAccountApplication } from "./role-access";
import type { Env, IdentityPrincipal } from "./types";

// Temporary user-approved testing exception, 2026-10-15. Create/delete audit was
// restored on 2026-12-28 for the account log; restore allowVerifiedDeletion=false
// before the first business release (tracked in TODO.md).
export const ACCOUNT_LIFECYCLE_TESTING = {
  allowVerifiedDeletion: true,
  recordCreateDeleteAudit: true,
} as const;

export function canDeleteVerifiedEmployee(request: Request, env: Env, actor: IdentityPrincipal): boolean {
  return ACCOUNT_LIFECYCLE_TESTING.allowVerifiedDeletion && actor.workspaceRole === "SUPER_ADMIN"
    && isCoreAccountApplication(env, request.headers.get("x-identity-application")?.trim().toUpperCase() ?? "");
}
