"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.findUserByEmail = findUserByEmail;
exports.findUserById = findUserById;
exports.sanitizeUser = sanitizeUser;
const db_1 = require("../db");
async function findUserByEmail(email) {
    return db_1.prisma.user.findUnique({ where: { email } });
}
async function findUserById(id) {
    return db_1.prisma.user.findUnique({ where: { id } });
}
function sanitizeUser(user) {
    const { passwordHash, ...safeUser } = user;
    return safeUser;
}
