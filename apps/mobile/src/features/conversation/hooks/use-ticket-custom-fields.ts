import { FormContextType, FormEntityType, type FormFieldType } from '@xyne/shared';
import { useMemo, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';

import { useLatestRef } from '@/src/components/input-composer/utils/use-latest-ref';
import {
  resolveBoardAdditionalFields,
  resolveLeftoverFieldValues,
  type FormEntityValueRow,
} from '@/src/features/xyne-desks/detail/custom-fields/board-form-entity-values';
import {
  formatLeftoverFieldValue,
  getFieldEffectiveRaw,
  getFormEntityFieldEnum,
  getFormEntityFieldName,
  getFormEntityFieldType,
  isFormFieldEmpty,
} from '@/src/features/xyne-desks/detail/custom-fields/form-field-helpers';
import { isFieldActive } from '@/src/features/xyne-desks/detail/custom-fields/form-field-shared';
import type { MembershipFormFieldRow } from '@/src/features/xyne-desks/detail/custom-fields/resolve-display-form-fields';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useUsers } from '@/src/hooks/useUsers';
import { useZero } from '@/src/hooks/useZero';
import { getUserDisplayName } from '@/src/utils/channel-utils';
import { runTicketMutation } from '@/src/screens/ticket-details/run-ticket-mutation';
import { showMessageToast } from '@/src/utils/toast';
import { mutators } from '@/src/zero/mutators';
import { queries } from '@/src/zero/queries';

import { customFieldValueLabel } from '../model/ticket-card';

export type TicketCustomField = {
  key: string;
  name: string;
  type: FormFieldType;
  raw: unknown;
  /** The value as the row shows it; empty when unset. */
  label: string;
  options: string[] | undefined;
  save: (values: string[]) => void;
};

type LeftoverField = { key: string; name: string; value: string };

/**
 * The board's custom fields for a ticket, read and saved as the classic
 * `TicketCustomFieldsSection` does: branch children only while their parent
 * option is picked, empty fields last and hidden until asked for, and values
 * left from fields the board no longer defines.
 */
export function useTicketCustomFields({
  ticketId,
  boardId,
  workspaceId,
}: {
  ticketId: string;
  boardId: string | null;
  workspaceId: string | null | undefined;
}) {
  const zeroRef = useLatestRef(useZero());
  const users = useUsers();
  const [showEmpty, setShowEmpty] = useState(false);

  const [formEntityValues] = useCachedQuery(
    queries.getFormEntityValuesByEntityId({ entityId: ticketId }),
    { enabled: Boolean(ticketId) },
  );
  const [formMapping] = useCachedQuery(
    queries.getFormMappingByContextId({
      contextId: boardId ?? '',
      contextType: FormContextType.BOARD,
      entityType: FormEntityType.TICKET,
    }),
    { enabled: Boolean(boardId) },
  );

  const mapping = useMemo(
    () =>
      formMapping
        ? {
            formId: formMapping.formId,
            formFields: formMapping.formFields as unknown as MembershipFormFieldRow[],
          }
        : undefined,
    [formMapping],
  );
  const values = useMemo(
    () => (formEntityValues ?? []) as FormEntityValueRow[],
    [formEntityValues],
  );

  const allFields = useMemo(() => {
    if (!workspaceId) return [];
    const resolved = resolveBoardAdditionalFields({
      formMapping: mapping,
      formEntityValues: values,
      boardId,
      ticketId,
      workspaceId,
    });
    const fieldDefs = resolved.map(field => ({
      id: field.fieldId,
      fieldEnum:
        field.globalField?.fieldOptions ??
        field.globalField?.fieldEnum ??
        field.formField?.globalField?.fieldOptions ??
        field.formField?.globalField?.fieldEnum ??
        field.formField?.fieldOptions ??
        field.formField?.fieldEnum,
    }));
    const effectiveValue = (fieldId: string): string | undefined => {
      const parent = resolved.find(field => field.fieldId === fieldId);
      const raw = parent ? getFieldEffectiveRaw(parent) : undefined;
      return typeof raw === 'string' ? raw : undefined;
    };
    const parentOptionIdByFieldId = new Map(
      (mapping?.formFields ?? []).map(row => [row.globalFieldId ?? row.id, row.parentOptionId]),
    );
    return resolved
      .filter(field => {
        const parentOptionId = parentOptionIdByFieldId.get(field.fieldId) ?? null;
        return !parentOptionId || isFieldActive({ parentOptionId }, fieldDefs, effectiveValue);
      })
      .sort((a, b) => Number(isFormFieldEmpty(a)) - Number(isFormFieldEmpty(b)));
  }, [boardId, mapping, ticketId, values, workspaceId]);

  const userById = useMemo(() => new Map(users.map(user => [user.id, user])), [users]);
  const leftovers: LeftoverField[] = resolveLeftoverFieldValues({
    formMapping: mapping,
    formEntityValues: values,
    boardId,
  }).map(field => ({
    key: field.resolvedFieldId,
    name: field.fieldName,
    value: formatLeftoverFieldValue(field, userById),
  }));

  const save = (
    formEntityValueId: string,
    newValue: string[],
    isPlaceholder: boolean,
    membershipFieldId: string | null,
  ): void => {
    if (!isPlaceholder) {
      void runTicketMutation(
        zeroRef.current.mutate(
          mutators.formEntityValue.update({ formEntityValueId, newValue, updatedAt: Date.now() }),
        ),
        'Failed to save field',
      );
      return;
    }
    if (!boardId) {
      showMessageToast('Cannot save field without a board.', 'error');
      return;
    }
    // Current shared pin looks up form_fields by membership id.
    const fieldId = membershipFieldId ?? formEntityValueId.replace(/^(placeholder|prefill)-/, '');
    void runTicketMutation(
      zeroRef.current.mutate(
        mutators.formEntityValue.create({
          id: uuidv4(),
          entityId: ticketId,
          entityType: FormEntityType.TICKET,
          fieldId,
          newValue,
          timestamp: Date.now(),
          contextId: boardId,
        }),
      ),
      'Failed to save field',
    );
  };

  const now = new Date();
  const nameOf = (userId: string): string => {
    const user = userById.get(userId);
    return user ? getUserDisplayName(user) : userId;
  };
  const hiddenEmptyCount = allFields.filter(isFormFieldEmpty).length;
  const fields: TicketCustomField[] = (
    showEmpty ? allFields : allFields.filter(field => !isFormFieldEmpty(field))
  ).map(field => {
    const type = getFormEntityFieldType(field);
    const raw = getFieldEffectiveRaw(field);
    return {
      key: field.resolvedFieldId,
      name: getFormEntityFieldName(field),
      type,
      raw,
      label: customFieldValueLabel(type, raw, nameOf, now),
      options: getFormEntityFieldEnum(field),
      save: next => save(field.id, next, field.isPlaceholder, field.formField?.id ?? null),
    };
  });

  return {
    fields,
    /** The workspace's people, for a person field's picker. */
    users,
    leftovers,
    /** Nothing to show: the board defines no fields and none are left over. */
    isEmpty: allFields.length === 0 && leftovers.length === 0,
    /** How many empty fields are hidden, for the "Show 2 empty fields" toggle. */
    emptyCount: hiddenEmptyCount,
    /** Whether the toggle shows: some are empty, or they are on show. */
    hasEmptyToggle: (hiddenEmptyCount > 0 || showEmpty) && allFields.length > 0,
    showEmpty,
    toggleEmpty: (): void => setShowEmpty(current => !current),
  };
}
