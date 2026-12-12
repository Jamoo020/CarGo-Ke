"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prisma = void 0;
const client_1 = require("@prisma/client");
function convertDecimalsToNumbers(value) {
    if (value instanceof client_1.Prisma.Decimal) {
        return value.toNumber();
    }
    if (Array.isArray(value)) {
        return value.map(convertDecimalsToNumbers);
    }
    if (value !== null && typeof value === "object" && !(value instanceof Date)) {
        return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [
            key,
            convertDecimalsToNumbers(nestedValue),
        ]));
    }
    return value;
}
const basePrisma = new client_1.PrismaClient({
    log: [
        { emit: "event", level: "query" },
        { emit: "event", level: "info" },
        { emit: "event", level: "warn" },
        { emit: "event", level: "error" },
    ],
});
basePrisma.$on("query", (event) => {
    if (process.env.NODE_ENV === "development") {
        console.debug(`Prisma query: ${event.query} | params: ${event.params}`);
    }
});
exports.prisma = basePrisma.$extends({
    name: "decimal-to-number",
    query: {
        $allModels: {
            async $allOperations({ args, query }) {
                return convertDecimalsToNumbers(await query(args));
            },
        },
    },
});
