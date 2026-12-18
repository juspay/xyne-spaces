import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FormFieldType, type EtaManagementView } from '@xyne/shared';

import type { TicketPreview } from '@/src/features/chat/v2/paint/chatPaint.types';
import {
  customDateSaveValue,
  customDateValue,
  customFieldEditor,
  customFieldValueLabel,
  dayMonthLabel,
  dueDateLabel,
  etaNotes,
  planningRiskNotice,
  ticketCardLabel,
  ticketCardModel,
} from '@/src/features/conversation/model/ticket-card';

const preview: TicketPreview = {
  ticketId: 'XYN-241',
  title: 'Make the payment ID once',
  description: null,
  statusLabel: 'In progress',
  priority: 'CRITICAL',
};

describe('ticketCardModel', () => {
  it('reads the number, title, status and priority', () => {
    const model = ticketCardModel(preview, { statusV2: 'STARTED' });
    assert.equal(model.number, 'XYN-241');
    assert.equal(model.title, 'Make the payment ID once');
    assert.deepEqual(model.status, { label: 'In progress', value: 'STARTED' });
    assert.deepEqual(model.priority, { label: 'Urgent', value: 'CRITICAL' });
    assert.equal(model.dueLabel, null);
  });

  it('names each priority', () => {
    const label = (priority: string): string | undefined =>
      ticketCardModel({ ...preview, priority }, null).priority?.label;
    assert.equal(label('LOW'), 'Low');
    assert.equal(label('MEDIUM'), 'Medium');
    assert.equal(label('HIGH'), 'High');
  });

  it('leaves an unknown priority off and reads an unknown status as to-do', () => {
    const model = ticketCardModel({ ...preview, priority: null }, null);
    assert.equal(model.priority, null);
    assert.equal(model.status.value, 'TODO');
  });

  it('marks finished and stopped tickets', () => {
    assert.equal(ticketCardModel(preview, { statusV2: 'COMPLETED' }).status.value, 'COMPLETED');
    assert.equal(ticketCardModel(preview, { statusV2: 'paused' }).status.value, 'PAUSED');
    assert.equal(ticketCardModel(preview, { statusV2: 'CANCELLED' }).status.value, 'CANCELLED');
  });

  it('shows the ETA as a date', () => {
    const eta = new Date(2026, 9, 15, 12).getTime();
    assert.equal(ticketCardModel(preview, { eta }).dueLabel, '15 Oct');
  });
});

describe('dayMonthLabel', () => {
  it('takes milliseconds or seconds', () => {
    const ms = new Date(2026, 0, 3, 12).getTime();
    assert.equal(dayMonthLabel(ms), '3 Jan');
    assert.equal(dayMonthLabel(Math.floor(ms / 1000)), '3 Jan');
  });

  it('is empty without a time', () => {
    assert.equal(dayMonthLabel(null), '');
    assert.equal(dayMonthLabel(0), '');
  });
});

describe('ticketCardLabel', () => {
  it('reads the card in drawing order, with the ETA the card leaves to the details', () => {
    const eta = new Date(2026, 9, 15, 12).getTime();
    const model = ticketCardModel(preview, { statusV2: 'STARTED', eta });
    assert.equal(
      ticketCardLabel(model, 'Arjun Kapoor'),
      'Ticket XYN-241, Make the payment ID once, In progress, Urgent priority, assigned to Arjun Kapoor, due 15 Oct',
    );
  });

  it('says when no one is on it and leaves out what is not set', () => {
    const model = ticketCardModel({ ...preview, priority: null }, null);
    assert.equal(
      ticketCardLabel(model, null),
      'Ticket XYN-241, Make the payment ID once, In progress, unassigned',
    );
  });
});

describe('dueDateLabel', () => {
  const now = new Date(2026, 5, 1);

  it('leaves the year off this year and adds it otherwise', () => {
    assert.equal(dueDateLabel(new Date(2026, 9, 15).getTime(), now), '15 Oct');
    assert.equal(dueDateLabel(new Date(2027, 9, 15).getTime(), now), '15 Oct 2027');
    assert.equal(dueDateLabel(null, now), '');
  });
});

describe('etaNotes', () => {
  const view = {
    autoEnabled: false,
    forecastStatus: 'COMPLETE',
    forecastIncompleteReason: null,
    planningRiskState: 'ACTIVE',
    isPaused: false,
    severity: 'NONE',
    stageDeadline: null,
    ticketDue: null,
  } as unknown as EtaManagementView;

  it('is empty without a view or anything to note', () => {
    assert.deepEqual(etaNotes(null), []);
    assert.deepEqual(etaNotes(view), []);
  });

  it('notes a planning risk, marked when paused, and an incomplete estimate', () => {
    assert.deepEqual(
      etaNotes({
        ...view,
        severity: 'PLANNING_RISK',
        isPaused: true,
        forecastStatus: 'INCOMPLETE',
      }),
      [
        { label: 'Planning risk (paused)', tone: 'warning' },
        { label: 'Estimate incomplete', tone: 'muted' },
      ],
    );
  });

  it('offers the acknowledgement only for an active planning risk', () => {
    assert.equal(planningRiskNotice(view), null);
    assert.equal(
      planningRiskNotice({
        ...view,
        severity: 'PLANNING_RISK',
        planningRiskState: 'ACKNOWLEDGED',
      } as EtaManagementView),
      null,
    );
    const notice = planningRiskNotice({ ...view, severity: 'PLANNING_RISK' });
    assert.match(notice ?? '', /^The current stage deadline is later than the ticket due date\./);
    assert.match(notice ?? '', /Automatic recalculation is off/);
  });
});

describe('custom fields', () => {
  const now = new Date(2026, 5, 1);
  const nameOf = (id: string): string => (id === 'u1' ? 'Asha' : id);

  it('picks the editor the classic field row does', () => {
    assert.equal(customFieldEditor(FormFieldType.BOOLEAN), 'boolean');
    assert.equal(customFieldEditor(FormFieldType.SINGLE_SELECT), 'single');
    assert.equal(customFieldEditor(FormFieldType.MULTI_SELECT), 'multi');
    assert.equal(customFieldEditor(FormFieldType.USER), 'user');
    assert.equal(customFieldEditor(FormFieldType.DATE), 'date');
    assert.equal(customFieldEditor(FormFieldType.NUMBER), 'number');
    assert.equal(customFieldEditor(FormFieldType.DOC), 'text');
  });

  it('reads values as words', () => {
    assert.equal(customFieldValueLabel(FormFieldType.BOOLEAN, 'true', nameOf, now), 'Yes');
    assert.equal(
      customFieldValueLabel(FormFieldType.USER, ['user:u1', 'u2'], nameOf, now),
      'Asha, u2',
    );
    assert.equal(
      customFieldValueLabel(FormFieldType.MULTI_SELECT, '["a","b"]', nameOf, now),
      'a, b',
    );
    assert.equal(customFieldValueLabel(FormFieldType.DATE, '2026-10-15', nameOf, now), '15 Oct');
    assert.equal(customFieldValueLabel(FormFieldType.STRING, null, nameOf, now), '');
  });

  it('stores and reads a date field as a day', () => {
    const ms = customDateValue('2026-10-15');
    assert.notEqual(ms, null);
    assert.deepEqual(customDateSaveValue(ms), ['2026-10-15']);
    assert.deepEqual(customDateSaveValue(null), []);
    assert.equal(customDateValue('nope'), null);
    assert.equal(customDateValue(''), null);
  });
});
