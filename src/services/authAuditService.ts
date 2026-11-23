import { createAuditLog } from "./adminAuditService";
import type { PrismaTransactionClient } from "../db";

export type AuthAuditAction =
  | "LOGIN_SUCCESS"
  | "LOGIN_FAILED"
  | "REGISTRATION_SUCCESS"
  | "REGISTRATION_FAILED";

export interface AuthAuditRequestContext {
  ipAddress: string | null;
  userAgent: string | null;
}

interface CreateAuthAuditEventParams {
  action: AuthAuditAction;
  actorId: string | null;
  emailAttempted: string;
  reason?: string | null;
  requestContext?: AuthAuditRequestContext;
  tx?: PrismaTransactionClient;
}

export async function createAuthAuditEvent(params: CreateAuthAuditEventParams) {
  const failed = params.action.endsWith("_FAILED");

  return createAuditLog({
    actorId: params.actorId,
    entity: params.actorId ? "User" : "Authentication",
    entityId: params.actorId ?? "unknown",
    action: params.action,
    reason: params.reason ?? null,
    result: failed ? "FAILURE" : "SUCCESS",
    metadata: {
      emailAttempted: params.emailAttempted,
      ipAddress: params.requestContext?.ipAddress ?? null,
      userAgent: params.requestContext?.userAgent ?? null,
    },
    tx: params.tx,
  });
}

export function logAuthAuditEventBestEffort(params: CreateAuthAuditEventParams): void {
  void createAuthAuditEvent(params).catch((error) => {
    console.error("[AuthAudit] Failed to log event", error);
  });
}
