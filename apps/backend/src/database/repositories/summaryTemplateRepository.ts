import type { Prisma } from '@prisma/client';
import type { DbSummaryTemplate } from '@/database/db';
import { DatabaseClient } from '@/database/client';

export class SummaryTemplateRepository {
  private readonly db = DatabaseClient.getInstance();

  findById(id: string): Promise<DbSummaryTemplate | null> {
    return this.db.summaryTemplate.findUnique({ where: { id } });
  }

  listByWorkspace(workspaceId: string): Promise<DbSummaryTemplate[]> {
    return this.db.summaryTemplate.findMany({
      where: { workspaceId },
      orderBy: [{ name: 'asc' }, { version: 'desc' }, { id: 'asc' }],
    });
  }

  create(data: Prisma.SummaryTemplateUncheckedCreateInput): Promise<DbSummaryTemplate> {
    return this.db.summaryTemplate.create({ data });
  }

  update(id: string, data: Prisma.SummaryTemplateUncheckedUpdateInput): Promise<DbSummaryTemplate> {
    return this.db.summaryTemplate.update({ where: { id }, data });
  }

  delete(id: string): Promise<DbSummaryTemplate> {
    return this.db.summaryTemplate.delete({ where: { id } });
  }
}
