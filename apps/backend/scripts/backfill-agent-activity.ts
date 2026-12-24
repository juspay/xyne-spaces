import { PrismaClient } from '@prisma/client';
import { UserType } from '@xyne/shared';
import { isSpacesAppClawAgent } from '../src/services/clawAgentService';

const prisma = new PrismaClient();
const dryRun = process.argv.includes('--dry-run');

async function agentSenderIds(): Promise<string[]> {
  const agents = await prisma.user.findMany({ where: { userType: UserType.AGENT }, select: { id: true } });
  const appBots = await prisma.installedApps.findMany({
    where: { user: { userType: UserType.APP } },
    select: { appId: true, userId: true },
  });

  const agentAppIds = new Set<string>();
  for (const appId of new Set(appBots.map((row) => row.appId))) {
    if (await isSpacesAppClawAgent(appId)) agentAppIds.add(appId);
  }

  return [
    ...agents.map((user) => user.id),
    ...appBots.filter((row) => row.userId && agentAppIds.has(row.appId)).map((row) => row.userId as string),
  ];
}

async function backfillSender(senderId: string): Promise<number> {
  const latestByThread = await prisma.message.groupBy({
    by: ['conversationId'],
    where: { senderId, isDeleted: false },
    _max: { createdAt: true },
  });

  let updated = 0;
  for (const { conversationId, _max } of latestByThread) {
    const at = _max.createdAt;
    if (!at) continue;
    const where = {
      conversationId,
      OR: [{ lastAgentActivityAt: null }, { lastAgentActivityAt: { lt: at } }],
    };
    if (dryRun) {
      updated += await prisma.conversation.count({ where });
      continue;
    }
    const { count } = await prisma.conversation.updateMany({ where, data: { lastAgentActivityAt: at } });
    updated += count;
  }
  return updated;
}

async function main() {
  const senderIds = await agentSenderIds();
  console.log(`${senderIds.length} agent bot users found${dryRun ? ' (dry run)' : ''}`);

  let total = 0;
  for (const senderId of senderIds) {
    const count = await backfillSender(senderId);
    total += count;
    if (count > 0) console.log(`${senderId}: ${count}`);
  }
  console.log(`${dryRun ? 'Would update' : 'Updated'} ${total} thread rows`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
