import { PrismaClient } from "@prisma/client";
import { withRetry, retryForever } from "./retry.js";
import { createLogger } from "./logger.js";
import { aclExtension } from "./acl/backstop.js";

const log = createLogger("db");

const basePrisma = new PrismaClient();

// Every query runs as the acting principal (acl/backstop.ts), then retries on a transient error.
export const prisma = basePrisma.$extends(aclExtension).$extends({
  query: {
    $allOperations({ operation, model, args, query }) {
      return withRetry(() => query(args), `prisma.${model ?? "raw"}.${operation}`);
    },
  },
});

export type AppPrismaClient = typeof prisma;

export type AppTransactionClient = Omit<
  AppPrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

export async function connectDb(): Promise<void> {
  await retryForever(() => basePrisma.$connect(), "prisma.connect");
  log.info("[db] Connected successfully");
}
