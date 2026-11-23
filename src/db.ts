import { Prisma, PrismaClient } from "@prisma/client";

type DecimalAsNumber<T> =
  T extends Prisma.Decimal ? number
    : T extends Date ? T
      : T extends ReadonlyArray<infer Item> ? DecimalAsNumber<Item>[]
        : T extends object ? { [Key in keyof T]: DecimalAsNumber<T[Key]> }
          : T;

function convertDecimalsToNumbers<T>(value: T): DecimalAsNumber<T> {
  if (value instanceof Prisma.Decimal) {
    return value.toNumber() as DecimalAsNumber<T>;
  }

  if (Array.isArray(value)) {
    return value.map(convertDecimalsToNumbers) as DecimalAsNumber<T>;
  }

  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [
        key,
        convertDecimalsToNumbers(nestedValue),
      ]),
    ) as DecimalAsNumber<T>;
  }

  return value as DecimalAsNumber<T>;
}

const basePrisma = new PrismaClient({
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

export const prisma = basePrisma.$extends({
  name: "decimal-to-number",
  query: {
    $allModels: {
      async $allOperations({ args, query }) {
        return convertDecimalsToNumbers(await query(args));
      },
    },
  },
});

type InteractiveTransactionCallback = Extract<
  Parameters<typeof prisma.$transaction>[0],
  (...args: never[]) => unknown
>;

export type PrismaTransactionClient = Parameters<InteractiveTransactionCallback>[0];
