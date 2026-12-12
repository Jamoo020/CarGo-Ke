"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createAuditLog = createAuditLog;
exports.createAdminAuditLog = createAdminAuditLog;
const db_1 = require("../db");
async function createAuditLog(params) {
    const client = params.tx ?? db_1.prisma;
    return client.auditLog.create({
        data: {
            actorId: params.actorId,
            entity: params.entity,
            entityId: params.entityId,
            action: params.action,
            capability: params.capability ?? null,
            previousState: params.previousState ?? null,
            newState: params.newState ?? null,
            reason: params.reason ?? null,
            result: params.result ?? null,
            metadata: params.metadata ? params.metadata : null,
        },
    });
}
async function createAdminAuditLog(params) {
    return createAuditLog(params);
}
