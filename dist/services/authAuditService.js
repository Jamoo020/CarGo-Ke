"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createAuthAuditEvent = createAuthAuditEvent;
exports.logAuthAuditEventBestEffort = logAuthAuditEventBestEffort;
const adminAuditService_1 = require("./adminAuditService");
async function createAuthAuditEvent(params) {
    const failed = params.action.endsWith("_FAILED");
    return (0, adminAuditService_1.createAuditLog)({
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
function logAuthAuditEventBestEffort(params) {
    void createAuthAuditEvent(params).catch((error) => {
        console.error("[AuthAudit] Failed to log event", error);
    });
}
