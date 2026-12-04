import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { TicketPreview } from '@/src/features/chat/v2/paint/chatPaint.types';
import {
  dayMonthLabel,
  dueDateLabel,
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
    assert.deepEqual(model.status, { label: 'In progress', glyph: 'inProgress' });
    assert.deepEqual(model.priority, { label: 'Urgent', lit: 3, isUrgent: true });
    assert.equal(model.dueLabel, null);
  });

  it('lights one bar per priority step', () => {
    const lit = (priority: string): number | undefined =>
      ticketCardModel({ ...preview, priority }, null).priority?.lit;
    assert.equal(lit('LOW'), 1);
    assert.equal(lit('MEDIUM'), 2);
    assert.equal(lit('HIGH'), 3);
  });

  it('leaves an unknown priority off and reads an unknown status as to-do', () => {
    const model = ticketCardModel({ ...preview, priority: null }, null);
    assert.equal(model.priority, null);
    assert.equal(model.status.glyph, 'todo');
  });

  it('marks finished and stopped tickets', () => {
    assert.equal(ticketCardModel(preview, { statusV2: 'COMPLETED' }).status.glyph, 'done');
    assert.equal(ticketCardModel(preview, { statusV2: 'PAUSED' }).status.glyph, 'blocked');
    assert.equal(ticketCardModel(preview, { statusV2: 'CANCELLED' }).status.glyph, 'blocked');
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
