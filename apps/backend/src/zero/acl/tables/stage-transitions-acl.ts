import type { DeleteID, InsertValue, Transaction, UpdateValue, UpsertValue } from '@rocicorp/zero';
import { Schema } from '@xyne/shared';
import { BaseACL } from '../core/base-acl';
import { MutationACLError, type TableSchema } from '../core/types';
import { assertWorkspaceMatch } from '../core/workspace-match';
import { zql } from '../../queries';

export class StageTransitionsACL extends BaseACL<'stage_transitions'> {
  // Queries join the form by id with no workspace filter. A missing form is allowed; another workspace's is not.
  private async verifyFormNotForeign(formId: string | null | undefined, tx: Transaction<Schema>): Promise<void> {
    if (!formId) return;
    const form = await tx.run(zql.forms.where('id', formId).one());
    if (form && form.workspaceId !== this.ctx.workspaceId) {
      throw new MutationACLError('Stage transition failed: form not found in this workspace', 'stage_transitions');
    }
  }

  async canInsert(args: InsertValue<TableSchema<'stage_transitions'>>, tx: Transaction<Schema>): Promise<void> {
    assertWorkspaceMatch(this.ctx, args.workspaceId as string, 'stage_transitions');
    await this.verifyFormNotForeign(args.formId, tx);
  }

  async canUpdate(args: UpdateValue<TableSchema<'stage_transitions'>>, tx: Transaction<Schema>): Promise<void> {
    const row = await tx.run(zql.stage_transitions.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('Stage transition update failed: transition does not exist', 'stage_transitions');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'stage_transitions');
    await this.verifyFormNotForeign(args.formId, tx);
  }

  async canDelete(args: DeleteID<TableSchema<'stage_transitions'>>, tx: Transaction<Schema>): Promise<void> {
    const row = await tx.run(zql.stage_transitions.where('id', args.id).one());
    if (!row) {
      throw new MutationACLError('Stage transition delete failed: transition does not exist', 'stage_transitions');
    }
    assertWorkspaceMatch(this.ctx, row.workspaceId, 'stage_transitions');
  }

  async canUpsert(_args: UpsertValue<TableSchema<'stage_transitions'>>, _tx: Transaction<Schema>): Promise<void> {
    throw new MutationACLError('Stage transition upsert failed: use insert or update separately', 'stage_transitions');
  }
}
