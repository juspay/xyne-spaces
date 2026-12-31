// The 30 empty-state drawings, by the name the app knows each one by. Each draws
// with the kit in geometry.mjs; generate.mjs turns them into the app's components.
import { rr, circ } from './geometry.mjs';

const PHONE =
  'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z';
const BUBBLE =
  'M30 10H90a18 18 0 0 1 18 18V52a18 18 0 0 1-18 18H52L34 84V70H30a18 18 0 0 1-18-18V28a18 18 0 0 1 18-18Z';
const TICKET =
  'M20 24H100a8 8 0 0 1 8 8V42a8 8 0 0 0 0 16V68a8 8 0 0 1-8 8H20a8 8 0 0 1-8-8V58a8 8 0 0 0 0-16V32a8 8 0 0 1 8-8Z';
const g = (t, inner) => `<g transform="${t}">${inner}</g>`;

const reel = (E, x, y) =>
  `<circle cx="${x}" cy="${y}" r="6.5" fill="${E.face}" stroke="${E.lineSoft}" stroke-width="1"/><circle cx="${x}" cy="${y}" r="2.2" fill="none" stroke="${E.lineSoft}" stroke-width="1"/>`;
const ticketFace = K =>
  K.line('M82 30V70', 1.2, K.E.lineSoft).replace('/>', ' stroke-dasharray="2.5 3.5"/>') +
  K.line('M24 40H56M24 48H46', 1.3);

export const DRAWINGS = {
  // Calls
  'calls-recorded': K =>
    K.solid(rr(14, 12, 92, 62, 12), {
      detail:
        K.recess(rr(33, 25, 54, 24, 12), {
          depth: 5,
          inside: reel(K.E, 48, 42) + reel(K.E, 72, 42),
        }) +
        K.line('M31 74L36.5 63a3 3 0 0 1 2.7-1.7H80.8a3 3 0 0 1 2.7 1.7L89 74') +
        K.dot(48, 68, 1.6, K.E.lineSoft) +
        K.dot(72, 68, 1.6, K.E.lineSoft) +
        [
          [21, 19],
          [99, 19],
          [21, 67],
          [99, 67],
        ]
          .map(([x, y]) => K.dot(x, y, 1.1, K.E.lineSoft))
          .join(''),
    }),
  'calls-all': K => K.solid(PHONE, { t: 'translate(60 44) scale(3.3) translate(-12 -12)', k: 3.3 }),
  'calls-missed': K =>
    K.solid(PHONE, { t: 'translate(52 50) scale(2.9) translate(-12 -12)', k: 2.9 }) +
    K.solid(circ(92, 22, 12), { depth: 5, detail: K.ink('M87.5 17.5l9 9M96.5 17.5l-9 9', 1.82) }),
  'calls-upcoming': K =>
    K.solid(rr(16, 20, 88, 62, 12), {
      detail:
        K.line('M16 38H104') +
        [0, 1, 2]
          .map(r =>
            [0, 1, 2, 3, 4].map(c => K.dot(32 + c * 14, 50 + r * 10, 1.4, K.E.lineSoft)).join(''),
          )
          .join(''),
    }) +
    K.wire('M42 12V28', 5, { depth: 3 }) +
    K.wire('M78 12V28', 5, { depth: 3 }),

  // Recordings
  'recordings-all': K =>
    K.solid(rr(42, 80, 36, 7, 3.5), { depth: 4 }) +
    K.wire('M60 70V80', 5, { depth: 3 }) +
    K.wire('M32 34v6a28 28 0 0 0 56 0v-6', 5, { depth: 3 }) +
    K.solid(rr(45, 6, 30, 52, 15), { depth: 6, detail: K.line('M51 20H69M50 28H70M51 36H69') }),
  'recordings-personal': K =>
    K.wire('M42 46V32a18 18 0 0 1 36 0v14', 7, { depth: 5 }) +
    K.solid(rr(24, 42, 72, 44, 12), {
      detail: K.recess('M60 52a6 6 0 0 1 3 11.2V70a3 3 0 0 1-6 0V63.2A6 6 0 0 1 60 52Z', {
        depth: 3,
      }),
    }),
  'recordings-threads': K =>
    K.solid(BUBBLE, {
      depth: 7,
      detail: [38, 46, 54, 62, 70, 78]
        .map((x, i) =>
          K.ink(`M${x} ${40 - [4, 9, 14, 9, 11, 4][i]}V${40 + [4, 9, 14, 9, 11, 4][i]}`, 2.1),
        )
        .join(''),
    }),

  // Bookmarks, drafts, sent
  'bookmarks-saved': K =>
    K.solid(
      'M36 8H84a8 8 0 0 1 8 8V84a2 2 0 0 1-3.2 1.6L60 66 31.2 85.6A2 2 0 0 1 28 84V16a8 8 0 0 1 8-8Z',
    ),
  'bookmarks-reminders': K =>
    K.solid('M-12 4a12 12 0 0 1 24 0Z', { depth: 4, t: 'translate(28 22) rotate(-38)' }) +
    K.solid('M-12 4a12 12 0 0 1 24 0Z', { depth: 4, t: 'translate(92 22) rotate(38)' }) +
    K.wire('M40 82l-6 8', 4, { depth: 3 }) +
    K.wire('M80 82l6 8', 4, { depth: 3 }) +
    K.solid(circ(60, 52, 32), {
      depth: 7,
      rim: 4.5,
      detail:
        K.ink('M60 34V52L72 59', 2.2) +
        K.dot(60, 52, 2.6) +
        [
          [60, 27.5],
          [84.5, 52],
          [60, 76.5],
          [35.5, 52],
        ]
          .map(([x, y]) => K.dot(x, y, 1.3, K.E.lineSoft))
          .join(''),
    }),
  'bookmarks-done': K => K.solid(circ(60, 46, 34), { detail: K.ink('M45 46l10 10 21-21', 2.4) }),
  drafts: K =>
    K.solid('M34 8H72L94 30V84a6 6 0 0 1-6 6H34a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6Z', { depth: 6 }) +
    K.solid('M72 8V24a6 6 0 0 0 6 6H94Z', { depth: 2, noGlow: true }) +
    K.solid(rr(-34, -6, 46, 12, 3), {
      depth: 4,
      t: 'translate(64 60) rotate(-40)',
      detail: g('translate(64 60) rotate(-40)', K.line('M-24 -6V6')),
    }) +
    K.solid('M12 -6L26 0L12 6Z', {
      depth: 4,
      noGlow: true,
      t: 'translate(64 60) rotate(-40)',
      detail: g(
        'translate(64 60) rotate(-40)',
        `<path d="M21 -2.2L26 0L21 2.2Z" fill="${K.E.line}"/>`,
      ),
    }),
  scheduled: K =>
    K.wire('M32 14V80', 3, { depth: 2 }) +
    K.wire('M88 14V80', 3, { depth: 2 }) +
    K.solid(rr(24, 80, 72, 8, 4), { depth: 4 }) +
    K.solid(
      'M40 14H80C80 34 64 40 64 47C64 54 80 60 80 80H40C40 60 56 54 56 47C56 40 40 34 40 14Z',
      {
        depth: 3,
        detail:
          `<path d="M43.5 80C46 70 74 70 76.5 80Z" fill="url(#${'PAT'})" stroke="${K.E.lineSoft}" stroke-width="1"/>` +
          K.line('M59 50V70', 1.2),
      },
    ) +
    K.solid(rr(24, 6, 72, 8, 4), { depth: 4 }),
  sent: K => K.solid('M106 12L70 88L55 58L14 44Z', { detail: K.line('M106 12L55 58') }),

  // Activity
  'activity-all': K =>
    K.container(
      'M34 12H86a6 6 0 0 1 5.6 3.8L107 54a8 8 0 0 1 .3 4.2L102.6 78A8 8 0 0 1 94.8 84H25.2A8 8 0 0 1 17.4 78L12.7 58.2A8 8 0 0 1 13 54L28.4 15.8A6 6 0 0 1 34 12Z',
      'M37.5 18H82.5a4 4 0 0 1 3.7 2.5L99 52H81.5a4 4 0 0 0-3.4 1.9l-3.3 5.3A4 4 0 0 1 71.4 61H48.6a4 4 0 0 1-3.4-1.9l-3.3-5.3A4 4 0 0 0 38.5 52H21L33.8 20.5A4 4 0 0 1 37.5 18Z',
      'M0 52H38.5a4 4 0 0 1 3.4 1.9l3.3 5.3A4 4 0 0 0 48.6 61H71.4a4 4 0 0 0 3.4-1.9l3.3-5.3A4 4 0 0 1 81.5 52H120V100H0Z',
    ),
  'activity-mentions': K =>
    K.solid(BUBBLE, {
      depth: 7,
      detail:
        K.ink('M67 33v8a5 5 0 0 0 10 0v-2a17 17 0 1 0-6.6 13.4', 2.24) +
        K.ink(circ(60, 40, 7), 2.24),
    }),
  'activity-replies': K =>
    K.solid(BUBBLE, {
      depth: 7,
      detail: K.ink('M50 26L40 36l10 10M40 36h22a12 12 0 0 1 12 12v2', 2.4),
    }),
  'activity-reactions': K =>
    K.solid(circ(56, 50, 32), {
      detail:
        K.recess(circ(45, 43, 3.6), { depth: 2 }) +
        K.recess(circ(67, 43, 3.6), { depth: 2 }) +
        K.ink('M43 57q13 12 26 0', 2.4),
    }) + K.solid(circ(92, 22, 12), { depth: 5, detail: K.ink('M92 16.5v11M86.5 22h11', 1.82) }),
  'activity-tickets': K =>
    K.solid(TICKET, { t: 'rotate(-6 60 50)', detail: g('rotate(-6 60 50)', ticketFace(K)) }),

  // Conversations
  dms: K =>
    K.solid(
      'M58 8H94a16 16 0 0 1 16 16V38a16 16 0 0 1-16 16H92V64L80 54H58a16 16 0 0 1-16-16V24a16 16 0 0 1 16-16Z',
      { depth: 6 },
    ) +
    K.solid(
      'M26 32H64a16 16 0 0 1 16 16V64a16 16 0 0 1-16 16H42L28 92V80H26a16 16 0 0 1-16-16V48a16 16 0 0 1 16-16Z',
      { depth: 6 },
    ),
  'all-caught-up': K =>
    K.solid(rr(14, 24, 84, 58, 10), { detail: K.line('M19 30L56 56L93 30') }) +
    K.solid(circ(96, 24, 12), { depth: 5, detail: K.ink('M90.5 24l4 4 7-7.5', 1.96) }),
  'group-chats': K =>
    K.solid(circ(80, 26, 11), { depth: 5 }) +
    K.solid('M58 82V74a22 22 0 0 1 44 0v8a4 4 0 0 1-4 4H62a4 4 0 0 1-4-4Z', { depth: 6 }) +
    K.solid(circ(46, 32, 13), { depth: 5 }) +
    K.solid('M18 88V80a28 28 0 0 1 56 0v8a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4Z', { depth: 6 }),
  channels: K =>
    K.solid(rr(12, 28, 96, 13, 6.5), { depth: 5 }) +
    K.solid(rr(12, 56, 96, 13, 6.5), { depth: 5 }) +
    K.solid(rr(37, 8, 13, 80, 6.5), { depth: 5, t: 'rotate(12 43.5 48)' }) +
    K.solid(rr(70, 8, 13, 80, 6.5), { depth: 5, t: 'rotate(12 76.5 48)' }),
  threads: K =>
    K.solid(rr(10, 8, 84, 40, 14), { depth: 6 }) +
    K.wire('M28 48V66a8 8 0 0 0 8 8H44', 4, { depth: 2 }) +
    K.solid(rr(44, 58, 66, 30, 12), { depth: 6 }),

  // Search and lists
  'search-none': K =>
    K.solid(rr(80, 35, 34, 14, 7), { depth: 5, t: 'rotate(45 52 42)' }) +
    K.solid(circ(52, 40, 30), { depth: 6, detail: K.recess(circ(52, 40, 22.5), { depth: 4 }) }),
  files: K =>
    K.solid('M12 24a8 8 0 0 1 8-8H44l10 10H100a8 8 0 0 1 8 8V80a8 8 0 0 1-8 8H20a8 8 0 0 1-8-8Z', {
      depth: 4,
    }) +
    K.solid('M12 44a8 8 0 0 1 8-8H100a8 8 0 0 1 8 8V80a8 8 0 0 1-8 8H20a8 8 0 0 1-8-8Z', {
      depth: 6,
    }),
  links: K =>
    K.wire(rr(8, 36, 50, 26, 13), 6, { depth: 4, t: 'rotate(-35 33 49)' }) +
    K.wire(rr(62, 36, 50, 26, 13), 6, { depth: 4, t: 'rotate(-35 87 49)' }),
  pinned: K =>
    K.wire('M60 60V92', 3, { depth: 2, t: 'rotate(20 60 50)' }) +
    K.solid(rr(40, 8, 40, 14, 7), { depth: 5, t: 'rotate(20 60 50)' }) +
    K.solid('M47 22H73L77 50H43Z', { depth: 5, t: 'rotate(20 60 50)' }) +
    K.solid(rr(30, 48, 60, 12, 6), { depth: 5, t: 'rotate(20 60 50)' }),
  tickets: K =>
    K.solid(TICKET, { t: 'rotate(8 64 40) translate(6 -8)' }) +
    K.solid(TICKET, {
      t: 'rotate(-6 56 56) translate(-4 8)',
      detail: g('rotate(-6 56 56) translate(-4 8)', ticketFace(K)),
    }),
  starred: K =>
    K.solid(
      'M60.00 10.00L70.58 35.44L98.04 37.64L77.12 55.56L83.51 82.36L60.00 68.00L36.49 82.36L42.88 55.56L21.96 37.64L49.42 35.44Z',
      { depth: 7 },
    ),
  'load-failed': K =>
    K.solid('M40 76H82a18 18 0 0 0 3.2-35.7A25 25 0 0 0 37.5 37.2A19.5 19.5 0 0 0 40 76Z', {
      depth: 7,
      detail: K.ink('M44 32L78 72', 2.2),
    }),
};
