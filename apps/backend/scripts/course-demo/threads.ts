import type { PersonKey } from './people';

/**
 * Channels, agents and chat threads of the CS201 demo workspace.
 *
 * Text tokens resolved by the seed:
 *   {@prof} {@coord} {@ta1} … {@s60}          people
 *   {@xyne} {@teaching-assistant} {@notes-maker}  agents
 *   {@group:tas} {@group:students} {@group:professor}
 *   {#doubts} …                                 channels
 *   {cI#N}  (agent replies only)                result row N (1-based) of run.tools[I]
 *
 * Citable rows per tool: meeting-insights → one per `hits` entry; search → one per hit;
 * thread → one per message of that thread; transcript, read-canvas, fetch-file → one.
 * search-tools, load-tools and write have no rows.
 */

export type AgentSlug = 'xyne' | 'teaching-assistant' | 'notes-maker';
export type Speaker = PersonKey | AgentSlug;

export const AGENTS: Array<{ slug: AgentSlug; name: string; description: string; color: string }> = [
  {
    slug: 'xyne',
    name: 'Xyne',
    description:
      'General assistant for CS201. Searches lecture recordings, channels and threads, and pulls together summaries across the course.',
    color: '#4f46e5',
  },
  {
    slug: 'teaching-assistant',
    name: 'Teaching Assistant',
    description:
      'Answers course doubts from the lecture transcripts, summaries and course material, with citations. Explains methods; never hands out problem-set solutions.',
    color: '#059669',
  },
  {
    slug: 'notes-maker',
    name: 'Notes Maker',
    description:
      'Turns lectures into revision material: notes, flashcards, traces and cheat sheets, delivered as Markdown or HTML files.',
    color: '#d97706',
  },
];

export type ChannelSpec = {
  slug: string;
  purpose: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  members: 'all' | Array<'prof' | 'tas' | 'students'>;
  agents: AgentSlug[];
  starred?: boolean;
};

export const CHANNELS: ChannelSpec[] = [
  {
    slug: 'announcements',
    purpose: 'Official CS201 updates from the course staff: problem sets, exams, schedule changes.',
    visibility: 'PUBLIC',
    members: 'all',
    agents: ['xyne'],
    starred: true,
  },
  {
    slug: 'lectures',
    purpose: 'Lecture recordings, transcripts and summaries. Discuss each lecture in its thread.',
    visibility: 'PUBLIC',
    members: 'all',
    agents: ['xyne', 'teaching-assistant', 'notes-maker'],
    starred: true,
  },
  {
    slug: 'resources',
    purpose: 'Syllabus, free textbooks, video lectures, papers and practice papers.',
    visibility: 'PUBLIC',
    members: 'all',
    agents: ['xyne', 'teaching-assistant'],
  },
  {
    slug: 'doubts',
    purpose: 'Ask anything about the course material. Tag the Teaching Assistant agent for answers at any hour.',
    visibility: 'PUBLIC',
    members: 'all',
    agents: ['xyne', 'teaching-assistant', 'notes-maker'],
    starred: true,
  },
  {
    slug: 'assignments',
    purpose: 'Problem sets and clarifications. Hints and methods only, no solutions.',
    visibility: 'PUBLIC',
    members: 'all',
    agents: ['xyne', 'teaching-assistant'],
  },
  {
    slug: 'ta-room',
    purpose: 'Course staff only: grading, review sessions and exam preparation.',
    visibility: 'PRIVATE',
    members: ['prof', 'tas'],
    agents: ['xyne', 'teaching-assistant', 'notes-maker'],
  },
  {
    slug: 'one-nighter',
    purpose: 'Students only. Late-night revision before the midterm.',
    visibility: 'PRIVATE',
    members: ['students'],
    agents: ['teaching-assistant', 'notes-maker'],
  },
];

export type ToolCall =
  | { t: 'search-tools'; query: string }
  | { t: 'load-tools'; names: string[] }
  | { t: 'meeting-insights'; query: string; hits: Array<{ lecture: number; segments: number[] }> }
  | { t: 'transcript'; lecture: number; segments: number[] }
  | { t: 'read-canvas'; lecture: number }
  | { t: 'search'; query: string; channel?: string; hits: string[] }
  | { t: 'thread'; thread: string }
  | { t: 'fetch-file'; file: string }
  | { t: 'write'; file: string };

export type Run = { tools: ToolCall[]; reasoning: string };

export type Line = {
  by: Speaker;
  text: string;
  /** Minutes after the thread starts; strictly increasing within a thread. */
  min: number;
  key?: string;
  react?: string;
  files?: string[];
  /** Required on agent lines, absent on human lines. */
  run?: Run;
};

export type ThreadStart = { daysAgo: number; at: string } | { lecture: number };
export type Thread = { key: string; channel: string; start: ThreadStart; lines: Line[] };

export const THREADS: Thread[] = [
  // ───────────────────────────── general ─────────────────────────────
  {
    key: 'general-welcome',
    channel: 'general',
    start: { daysAgo: 25, at: '17:00' },
    lines: [
      {
        by: 'prof',
        min: 0,
        react: '👋',
        text:
          'Welcome to CS201, Data Structures and Algorithms! This workspace is where the whole course lives.\n\n' +
          '{#announcements} is for official updates only. {#lectures} gets every recording, transcript and summary automatically, and each lecture has its own thread for discussion. {#resources} has the syllabus, free textbooks, videos and papers. {#assignments} is for problem sets and clarifications, and {#doubts} is for any question about the material.\n\n' +
          'We also have three agents. Xyne is the general assistant: it can search the lectures and channels and summarise them. Teaching Assistant answers doubts from the lectures and course material, with citations. Notes Maker turns lectures into notes, flashcards and cheat sheets. Tag them in the course channels; they explain ideas but will not hand out problem-set solutions.\n\n' +
          '{@coord} is our course co-ordinator, and {@ta1} leads the TA team. First lecture is tomorrow at 10.',
      },
      { by: 'coord', min: 7, text: 'Thanks Prof! Ping me for anything about access, groups or schedules. Glad to have everyone here 🙂' },
      { by: 's1', min: 15, text: 'Excited for this! Will the lectures be recorded?' },
      { by: 'ta1', min: 19, text: 'Yes, every lecture is recorded and summarised in {#lectures}. Office hours are Monday and Wednesday, 5 to 6 PM in Lab 3.' },
      { by: 's8', min: 33, text: 'Do we need to buy a textbook?' },
      { by: 'prof', min: 41, react: '🙌', text: 'No. Everything we use is free. I will post the links in {#resources} this week.' },
      { by: 's15', min: 52, text: 'The agents answering doubts at 2 AM is going to save me 😅' },
    ],
  },

  // ─────────────────────────── announcements ───────────────────────────
  {
    key: 'ann-course-plan',
    channel: 'announcements',
    start: { daysAgo: 25, at: '18:00' },
    lines: [
      {
        by: 'prof',
        min: 0,
        react: '📌',
        text:
          'Course plan and grading for CS201.\n\n' +
          'Weeks 1 to 3: asymptotics, sorting and recurrences, hashing, search trees and graphs. Week 4: midterm. Weeks 5 to 8: heaps, dynamic programming, minimum spanning trees and NP-completeness.\n\n' +
          'Grading: problem sets 30% (PS1 to PS4), midterm 30%, final 40%. You get 2 free late days across the whole semester. The full syllabus is in {#resources}.',
      },
      { by: 's20', min: 12, text: 'Are the 2 late days per problem set or total?' },
      { by: 'ta1', min: 18, text: 'Total, across the semester. Use them wisely.' },
      { by: 's36', min: 25, react: '👍', text: 'Got it, thanks!' },
    ],
  },
  {
    key: 'ann-ps1',
    channel: 'announcements',
    start: { daysAgo: 22, at: '10:30' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '📝',
        text:
          '{@group:students} Problem Set 1 is live in {#assignments}. It covers lectures 1 and 2 (asymptotics and recurrences) and is due Friday at 23:59. Submit a single PDF.\n\n' +
          'Clarifications go in the PS1 thread in {#assignments}, not here.',
      },
      { by: 's42', min: 9, text: 'Handwritten and scanned is fine?' },
      { by: 'ta1', min: 14, text: 'Yes, as long as it is readable.' },
    ],
  },
  {
    key: 'ann-ps2',
    channel: 'announcements',
    start: { daysAgo: 15, at: '19:00' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '📝',
        text:
          '{@group:students} Problem Set 2 is out in {#assignments}. It covers lectures 3 and 4 (quicksort and hashing) and is due a week from Friday at 23:59.\n\n' +
          'There is a coding part: implement Lomuto and Hoare partitioning and report swap counts.',
      },
      { by: 's13', min: 11, text: 'Is the coding part Python only?' },
      { by: 'ta2', min: 16, text: 'Python 3, standard library only. Submit the .py file along with the PDF.' },
    ],
  },
  {
    key: 'ann-midterm',
    channel: 'announcements',
    start: { daysAgo: 10, at: '14:00' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '📣',
        text:
          '{@group:students} Midterm details.\n\n' +
          'When: Tuesday of week 4, 10:00, main hall. Duration: 90 minutes.\n\n' +
          'Syllabus: lectures 1 to 5, plus BFS and DFS from lecture 6. Dijkstra is not on the midterm.\n\n' +
          'Closed book. You may bring one A4 sheet of handwritten notes, both sides. A practice paper will follow in {#resources}.',
      },
      {
        by: 'coord',
        min: 6,
        text: '{@xyne} can you check this post against what Prof said in today\'s lecture, so we don\'t contradict the recording?',
      },
      {
        by: 'xyne',
        min: 8,
        key: 'ann-midterm-xyne',
        run: {
          reasoning:
            'The co-ordinator wants the announcement checked against lecture 5, where the midterm was announced. Meeting insights over lecture 5 should surface the announcement segment and the segment about allowed material. I will compare each claim in the post with those and flag anything the lecture did not cover.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'midterm date syllabus closed book A4 sheet',
              hits: [{ lecture: 5, segments: [15, 16, 17] }],
            },
          ],
        },
        text:
          'I checked the post against the midterm announcement at the end of lecture 5. Everything that was said in the lecture matches:\n\n' +
          '| Item | Post | Lecture 5 |\n|---|---|---|\n' +
          '| Day and venue | Tuesday, main hall | Tuesday, main hall {c0#1} |\n' +
          '| Syllabus | Lectures 1 to 5 + BFS/DFS | Lectures 1 to 5 + BFS/DFS from lecture 6 {c0#1} |\n' +
          '| Dijkstra | Not included | Not on the midterm {c0#1} |\n' +
          '| Material allowed | Closed book, one handwritten A4 sheet, both sides | Same {c0#1} |\n\n' +
          'Two details in the post did not come from the lecture: the 10:00 start and the 90-minute duration. They are not contradicted anywhere, but students cannot check them against the recording, so it may help to keep them identical in the practice paper and any reminder. The lecture also said Rohan would post these details here, so this thread closes that action item {c0#1}.',
      },
      { by: 'ta1', min: 15, react: '✅', text: 'Thanks. 10:00 and 90 minutes are from the exam cell, I will keep them consistent everywhere.' },
      { by: 's38', min: 27, text: 'Can the A4 sheet be printed if we write it ourselves first?' },
      { by: 'ta1', min: 33, text: 'No, it has to be handwritten. That is the point of making it 🙂' },
    ],
  },
  {
    key: 'ann-midterm-reminder',
    channel: 'announcements',
    start: { daysAgo: 1, at: '17:00' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '🍀',
        text:
          '{@group:students} Midterm reminder: Tuesday, 10:00, main hall. Please be seated by 9:45 with your college ID.\n\n' +
          'Seating: roll numbers CS24B001 to CS24B030 on the left half, rows A to F. CS24B031 to CS24B060 on the right half, rows A to F.\n\n' +
          'Review session: Sunday, 4 to 6 PM, Lab 3. We will go through the practice paper and the most common doubts from {#doubts}.',
      },
      { by: 's49', min: 8, text: 'Will the review session be recorded?' },
      { by: 'ta1', min: 13, text: 'Yes, it will be in {#lectures} the same evening.' },
      { by: 'prof', min: 30, react: '❤️', text: 'All the best, everyone. Sleep well on Monday night, it matters more than one extra hour of revision.' },
    ],
  },

  // ───────────────────────────── resources ─────────────────────────────
  {
    key: 'res-syllabus',
    channel: 'resources',
    start: { daysAgo: 25, at: '16:30' },
    lines: [
      {
        by: 'prof',
        min: 0,
        react: '📌',
        files: ['syllabus'],
        text: 'The CS201 syllabus for this semester: schedule, grading, free textbooks and the academic integrity policy. Please read the integrity section carefully.',
      },
      { by: 's9', min: 22, text: '{@teaching-assistant} how is the course graded, and what is the late policy?' },
      {
        by: 'teaching-assistant',
        min: 23,
        run: {
          reasoning:
            'The student is asking about grading and late days, which are both stated in the syllabus PDF just shared. I will fetch the file and answer from it directly, and mention the integrity rule since it affects how the agents can help.',
          tools: [{ t: 'fetch-file', file: 'syllabus' }],
        },
        text:
          'From the syllabus {c0#1}:\n\n' +
          '| Component | Weight |\n|---|---|\n| Problem sets (PS1 to PS4) | 30% |\n| Midterm | 30% |\n| Final | 40% |\n\n' +
          '**Late policy:** 2 free late days across the whole semester, not per problem set {c0#1}.\n\n' +
          '**Integrity:** you may discuss ideas freely, but write your own solutions and code. The course agents can explain concepts and methods but will not hand out problem-set solutions {c0#1}.\n\n' +
          'The midterm is scheduled for week 4, after search trees and graphs, and covers the earlier material {c0#1}. Office hours are Monday and Wednesday, 17:00 to 18:00 in Lab 3 if you want to discuss any of this in person {c0#1}.',
      },
      { by: 's9', min: 29, react: '🙏', text: 'Perfect, thanks!' },
    ],
  },
  {
    key: 'res-textbooks',
    channel: 'resources',
    start: { daysAgo: 24, at: '16:00' },
    lines: [
      {
        by: 'prof',
        min: 0,
        react: '📚',
        text:
          'Free textbooks for the course. You do not need to buy anything.\n\n' +
          'Jeff Erickson, Algorithms (CC BY 4.0): https://jeffe.cs.illinois.edu/teaching/algorithms/ — best for recursion, recurrences and graph algorithms.\n\n' +
          'Pat Morin, Open Data Structures: https://opendatastructures.org/ — hash tables, search trees and skip lists, with code.\n\n' +
          'Sedgewick and Wayne, Algorithms 4th ed. booksite: https://algs4.cs.princeton.edu/ — very good on sorting, with Java implementations.',
      },
      { by: 'ta2', min: 14, text: 'The recursion chapter in Erickson is excellent for PS1. Read it before attempting the recurrence questions.' },
      { by: 's22', min: 40, react: '🔖', text: 'Saving all three, thank you!' },
    ],
  },
  {
    key: 'res-videos',
    channel: 'resources',
    start: { daysAgo: 23, at: '12:00' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '🎥',
        text:
          'Video lectures that match our course well.\n\n' +
          'MIT 6.006 Spring 2020 lecture videos: https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/video_galleries/lecture-videos/\n\n' +
          'Lecture 1 of 6.006 on YouTube, a good companion to our lecture 1: https://www.youtube.com/watch?v=ZA-tUyM_y7s\n\n' +
          'The 6.006 lecture notes: https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-spring-2020/pages/lecture-notes/\n\n' +
          'Coursera, Algorithms Part I (Sedgewick): https://www.coursera.org/learn/algorithms-part1\n\n' +
          'And VisuAlgo for animations of sorting, hashing, trees and graphs: https://visualgo.net/',
      },
      { by: 's29', min: 35, text: 'VisuAlgo is amazing for seeing merge sort step by step 🔥' },
      { by: 'ta4', min: 48, text: 'Wait until you see its AVL rotations. Very useful for lecture 5.' },
    ],
  },
  {
    key: 'res-papers',
    channel: 'resources',
    start: { daysAgo: 18, at: '09:00' },
    lines: [
      {
        by: 'prof',
        min: 0,
        react: '📄',
        text:
          'Original papers for the lectures ahead. They are short and readable, and reading at least one is worth it.\n\n' +
          'Lecture 3, quicksort: C. A. R. Hoare, Quicksort (1962): https://doi.org/10.1093/comjnl/5.1.10\n\n' +
          'Lecture 5, B-trees: Bayer and McCreight (1972): https://doi.org/10.1007/BF00288683\n\n' +
          'Lecture 5, skip lists: William Pugh (1990): https://doi.org/10.1145/78973.78977\n\n' +
          'Lecture 6, DFS and its applications: Tarjan (1972): https://doi.org/10.1137/0201010\n\n' +
          'Lecture 6, shortest paths: Dijkstra (1959): https://doi.org/10.1007/BF01386390\n\n' +
          'Lectures 1, 2 and 4 have no single paper; use the textbook chapters.',
      },
      { by: 's19', min: 26, text: 'Is the Hoare paper really only six pages?' },
      { by: 'prof', min: 34, text: 'Yes. Read it before Thursday\'s lecture.' },
      { by: 's29', min: 61, text: 'The Dijkstra paper is under three pages 🤯' },
      { by: 'ta4', min: 70, text: 'And Pugh\'s skip list paper is the easiest of all. Start there.' },
    ],
  },
  {
    key: 'res-practice',
    channel: 'resources',
    start: { daysAgo: 6, at: '15:00' },
    lines: [
      {
        by: 'prof',
        min: 0,
        react: '📝',
        files: ['midtermPractice'],
        text: 'Midterm practice paper. Same format and length as the real one. Attempt it under exam conditions, 90 minutes, with only your A4 sheet.',
      },
      {
        by: 'coord',
        min: 9,
        text: '{@teaching-assistant} can you map each question of the practice paper to the lecture it comes from, so students know what to revise? Topics only, no answers please.',
      },
      {
        by: 'teaching-assistant',
        min: 11,
        run: {
          reasoning:
            'I need the question list from the practice paper and the midterm scope from lecture 5. The paper itself gives the questions; the lecture 5 transcript confirms that BFS and DFS are the only lecture 6 topics included. I will give a topic map without solving anything.',
          tools: [
            { t: 'fetch-file', file: 'midtermPractice' },
            { t: 'transcript', lecture: 5, segments: [15] },
          ],
        },
        text:
          'Here is the map from the practice paper to the lectures {c0#1}. Topics only, as requested:\n\n' +
          '| Q | Topic | Lecture |\n|---|---|---|\n' +
          '| 1 | O vs Θ, log bases | 1 |\n' +
          '| 2 | Master theorem | 2 |\n' +
          '| 3 | Quicksort worst case with first-element pivot | 3 |\n' +
          '| 4 | Open addressing, tombstones | 4 |\n' +
          '| 5 | AVL inserts and rotations | 5 |\n' +
          '| 6 | BFS discovery order and distances | 6 |\n' +
          '| 7 | Cycle detection with DFS | 6 |\n\n' +
          'This matches the scope announced in lecture 5: lectures 1 to 5 plus BFS and DFS from lecture 6, and no Dijkstra {c1#1}. Every lecture has at least one question, so nothing in the syllabus can be skipped. Lecture 6 has two questions, but both are about traversals, not shortest paths with weights.',
      },
      { by: 's56', min: 24, text: 'Will solutions be released?' },
      { by: 'prof', min: 31, text: 'We will go through it at the review session. Try it on your own first.' },
    ],
  },

  // ──────────────────────────── assignments ────────────────────────────
  {
    key: 'asg-ps1',
    channel: 'assignments',
    start: { daysAgo: 22, at: '10:45' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '📝',
        files: ['ps1'],
        text: 'Problem Set 1: asymptotics and recurrences. Due Friday 23:59. Ask clarification questions in this thread.',
      },
      { by: 's3', min: 48, text: 'Q3: does i start at 1 and multiply by 3 each time, even though the inner loop runs to i?' },
      { by: 'ta3', min: 61, text: 'Yes, exactly as written. The inner loop depends on the current i, that is the whole point of the question.' },
      { by: 's27', min: 140, text: 'Q1: can we pick any n0 as long as it works?' },
      { by: 'ta2', min: 152, text: 'Any c and n0 that work are fine. State both clearly and show the inequality holds for all n at least n0.' },
      {
        by: 's19',
        min: 1450,
        text: '{@teaching-assistant} I\'m stuck on Q4, T(n) = 3T(n/4) + n log n. Can you just tell me which case it is?',
      },
      {
        by: 'teaching-assistant',
        min: 1451,
        run: {
          reasoning:
            'This is a graded question, so I must not give the case or the final bound. I will read Q4 from PS1 to quote what it asks, then use the lecture 2 segments where the master theorem and case 3 were explained to give the method.',
          tools: [
            { t: 'fetch-file', file: 'ps1' },
            { t: 'transcript', lecture: 2, segments: [8, 10] },
          ],
        },
        text:
          'I can\'t tell you the case, since Q4 is graded, but here is the method. Q4 asks you to name the case and verify any condition it requires {c0#1}.\n\n' +
          '1. Read off a, b and f(n) from the recurrence.\n' +
          '2. Compute n^(log_b a). Work out log_4 3 numerically, it is not a round number.\n' +
          '3. Compare f(n) with n^(log_b a), as Prof did for merge sort where they matched exactly {c1#1}.\n' +
          '4. If f(n) is polynomially larger, you are in case 3, but only if the regularity condition holds: a·f(n/b) ≤ k·f(n) for some constant k < 1 and large n {c1#1}. Prof said it holds for polynomials; n log n is not a pure polynomial, so you must check it yourself.\n\n' +
          'Write the inequality out with the log term and simplify. That check is the marks Q4 is looking for.',
      },
      { by: 's19', min: 1470, react: '👍', text: 'Ok, the log_4 3 part makes sense now. Thanks!' },
      { by: 's50', min: 2900, text: 'Is the bonus question graded normally or only extra credit?' },
      { by: 'ta1', min: 2915, text: 'Extra credit, up to 2 marks, capped at the PS1 maximum.' },
    ],
  },
  {
    key: 'asg-ps2',
    channel: 'assignments',
    start: { daysAgo: 15, at: '19:10' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        react: '📝',
        files: ['ps2'],
        text: 'Problem Set 2: sorting and hashing. Due a week from Friday, 23:59. Clarifications here please.',
      },
      { by: 's6', min: 90, text: 'Coding part: should hoare_partition return the final position of the pivot, like Lomuto does?' },
      {
        by: 'ta2',
        min: 104,
        text: 'No. Hoare returns a split point j such that everything in lo..j is at most everything in j+1..hi. The pivot is not necessarily at j. Recurse on both sides of the split.',
      },
      { by: 's6', min: 110, react: '🤯', text: 'That explains my infinite recursion 😅' },
      {
        by: 's48',
        min: 2950,
        text: '{@teaching-assistant} for Q4 can you show the final table? I want to check mine.',
      },
      {
        by: 'teaching-assistant',
        min: 2952,
        run: {
          reasoning:
            'The final table is the answer to a graded question, so I will not give it. I will read Q4 to restate the exact setup, and use the lecture 4 segments on linear probing and tombstones to explain how to check the table without revealing it.',
          tools: [
            { t: 'fetch-file', file: 'ps2' },
            { t: 'transcript', lecture: 4, segments: [12, 14] },
          ],
        },
        text:
          'I can\'t share the final table, since Q4 is graded, but here is how to check your own {c0#1}:\n\n' +
          '- **Insert:** compute k mod 11. If that slot is taken, try the next slot, wrapping around after slot 10. That is linear probing {c1#1}.\n' +
          '- **Count:** 8 keys in 11 slots is α ≈ 0.73, just above the 0.7 Prof suggested, so expect a few long runs. That is primary clustering, not a mistake {c1#1}.\n' +
          '- **Delete 41:** do not empty its slot. Mark it with a tombstone {c1#1}.\n' +
          '- **Search 30:** start at 30 mod 11 and probe forward. A tombstone means continue, an empty slot means stop {c1#1}.\n\n' +
          'If your search for 30 stops early at 41\'s old slot, the delete is wrong, not the insert.',
      },
      { by: 's48', min: 2960, text: 'I had emptied the slot for 41 😬 fixing it, thanks' },
      { by: 's30', min: 3100, text: 'For Q3, do we need the potential method or is summing the costs enough?' },
      { by: 'ta5', min: 3116, text: 'Summing the costs is enough, as long as the bound on the total is rigorous.' },
    ],
  },

  // ───────────────────────────── doubts ─────────────────────────────
  {
    key: 'doubt-big-o',
    channel: 'doubts',
    start: { daysAgo: 23, at: '19:30' },
    lines: [
      {
        by: 's23',
        min: 0,
        key: 'doubt-big-o-q',
        text: '{@teaching-assistant} if 3n² + 5n + 2 is O(n³), why would writing O(n³) in an answer be wrong?',
      },
      {
        by: 'teaching-assistant',
        min: 1,
        run: {
          reasoning:
            'This was asked during lecture 1 and the professor answered it there. I will pull the question, the answer about O being only an upper bound, and the exam guidance on tight bounds from the lecture 1 transcript.',
          tools: [{ t: 'transcript', lecture: 1, segments: [10, 11, 13] }],
        },
        text:
          'It isn\'t wrong, just loose. You asked this in lecture 1, and the answer was that Big-O is only an upper bound, so O(n³) is a valid but loose bound for 3n² + 5n + 2 {c0#1}.\n\n' +
          '- **O(g):** f grows no faster than g (upper bound).\n' +
          '- **Ω(g):** f grows at least as fast as g (lower bound).\n' +
          '- **Θ(g):** both at once, a tight bound {c0#1}.\n\n' +
          '3n² + 5n + 2 is Θ(n²): it is at most 10n² for n ≥ 1, and at least 3n². It is not Ω(n³), so it is not Θ(n³).\n\n' +
          'For exams: if the question asks for a tight bound, O(n³) loses marks because it is not tight. If it only asks for an upper bound, O is enough, but a tight Θ answer always gets full marks {c0#1}.',
      },
      { by: 's7', min: 9, text: 'So Θ is the safe default 🙏' },
      { by: 'ta2', min: 16, react: '💯', text: 'Yes, as long as you can justify both directions.' },
    ],
  },
  {
    key: 'doubt-master-case3',
    channel: 'doubts',
    start: { daysAgo: 21, at: '21:00' },
    lines: [
      {
        by: 's28',
        min: 0,
        text: '{@xyne} what exactly is the regularity condition in case 3 of the master theorem? Prof said it holds for polynomials, but what is it?',
      },
      {
        by: 'xyne',
        min: 2,
        run: {
          reasoning:
            'The master theorem and case 3 were covered in lecture 2, including an example with f(n) = n² and Arjun\'s three-level check. Meeting insights over lecture 2 should give me those moments. I will state the condition, verify it on the class example and connect it to the recursion-tree intuition.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'master theorem case 3 regularity condition',
              hits: [{ lecture: 2, segments: [8, 10, 11] }],
            },
          ],
        },
        text:
          'Recap from lecture 2: for T(n) = aT(n/b) + f(n), compare f(n) with n^(log_b a) {c0#1}. Case 3 is when f(n) is polynomially larger, and the answer is Θ(f(n)), provided the regularity condition holds {c0#1}.\n\n' +
          '**The condition:** a·f(n/b) ≤ k·f(n) for some constant k < 1 and all large n.\n\n' +
          '**Class example:** T(n) = 2T(n/2) + n². Then a·f(n/b) = 2·(n/2)² = n²/2 ≤ ½·n², so k = ½ works and T(n) = Θ(n²) {c0#1}.\n\n' +
          '**Why it matters:** it says the total work at each level of the recursion tree shrinks by a constant factor as you go down. That is the "shrinks" pattern in Arjun\'s three-level check {c0#1}. The levels then form a decreasing geometric series dominated by the root. For polynomials f(n) = n^d with d > log_b a this always holds, which is why Prof called it automatic for them.',
      },
      { by: 'ta3', min: 14, text: 'Good summary. In this course, just verify the inequality once in a line and you are fine.' },
      { by: 's28', min: 18, react: '👍', text: 'That makes it much clearer, thanks!' },
    ],
  },
  {
    key: 'doubt-random-pivot',
    channel: 'doubts',
    start: { daysAgo: 16, at: '20:15' },
    lines: [
      {
        by: 's33',
        min: 0,
        text: '{@teaching-assistant} if quicksort is n log n on average over random inputs anyway, why do we randomize the pivot?',
      },
      {
        by: 'teaching-assistant',
        min: 1,
        run: {
          reasoning:
            'Lecture 3 covered exactly this: randomness inside the algorithm versus in the input, and the good-pivot intuition. I will cite those transcript segments and the note on what the midterm expects.',
          tools: [{ t: 'transcript', lecture: 3, segments: [7, 8, 17] }],
        },
        text:
          'Because "average over random inputs" and "expected over the algorithm\'s coin flips" are different guarantees.\n\n' +
          'With a fixed pivot, the average case assumes the input is random. Real inputs often are not: already sorted data with a first-element pivot is exactly the Θ(n²) case. With a uniformly random pivot, the randomness is inside the algorithm, so the expected time is Θ(n log n) **for every input**, and no adversary can force the worst case {c0#1}.\n\n' +
          '**Intuition (Fatima\'s argument):** a random pivot lands in the middle half of the array with probability ½, and each such good pivot shrinks the problem by at least a quarter. So you expect a good pivot every two levels, and the recursion depth is O(log n) {c0#1}.\n\n' +
          'For the midterm you should be able to explain this argument. The full proof with indicator random variables is optional {c0#1}.',
      },
      { by: 's51', min: 10, text: 'Is randomized quicksort stable then?' },
      { by: 'ta4', min: 17, text: 'No, randomizing the pivot does not change that. Partitioning swaps over long distances, so equal keys can change order.' },
      { by: 's33', min: 20, react: '🙏', text: 'Thanks both!' },
    ],
  },
  {
    key: 'doubt-bfs-weighted',
    channel: 'doubts',
    start: { daysAgo: 7, at: '17:30' },
    lines: [
      {
        by: 's53',
        min: 0,
        key: 'doubt-bfs-weighted-q',
        text: '{@xyne} why can\'t we just use BFS for shortest paths when the edges have weights?',
      },
      {
        by: 'xyne',
        min: 2,
        run: {
          reasoning:
            'Lecture 6 covered why BFS gives shortest paths, Dijkstra for weighted graphs, a worked example where the direct edge loses, and what is on the midterm. Meeting insights over lecture 6 should return all of those. I will build the answer around the class example.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'BFS shortest paths weighted edges Dijkstra',
              hits: [{ lecture: 6, segments: [3, 5, 9, 13, 14] }],
            },
          ],
        },
        text:
          'BFS finds paths with the fewest **edges**, not the smallest total **weight**.\n\n' +
          'BFS works in unweighted graphs because it discovers vertices in order of distance: everything at distance k is dequeued before anything at distance k + 1, so the first time it reaches a vertex is along a shortest path {c0#1}. That argument assumes every edge costs 1.\n\n' +
          '**Lecture example:** A→B has weight 4, A→C has weight 1 and C→B has weight 2. BFS reaches B in one edge, by the direct edge of cost 4. The real shortest path is A→C→B with cost 3, and the direct edge is never used {c0#1}.\n\n' +
          'For non-negative weights you need Dijkstra: a priority queue of tentative distances, extract the closest vertex, and relax its edges {c0#1}.\n\n' +
          'For the midterm, only BFS and DFS are in scope. Dijkstra is for the final {c0#1}.',
      },
      { by: 'ta4', min: 12, text: 'Good question. For the midterm, practise BFS layer by layer, with the distance of every vertex written next to it.' },
      { by: 's53', min: 15, react: '👍', text: 'Makes sense now, thanks!' },
    ],
  },
  {
    key: 'doubt-avl-double',
    channel: 'doubts',
    start: { daysAgo: 6, at: '18:40' },
    lines: [
      {
        by: 's44',
        min: 0,
        key: 'doubt-avl-q',
        text: '{@teaching-assistant} when do I use a double rotation in AVL? I keep getting the insert 10, 20, 15 case wrong.',
      },
      {
        by: 'teaching-assistant',
        min: 2,
        run: {
          reasoning:
            'The lecture 5 canvas has the table of imbalance cases and fixes, and the transcript has the rotation explanation and Arjun\'s exam tip. I will classify the 10, 20, 15 example with that table and walk through both rotations.',
          tools: [
            { t: 'read-canvas', lecture: 5 },
            { t: 'transcript', lecture: 5, segments: [7, 8] },
          ],
        },
        text:
          'Use a double rotation when the new key went into the **inner** subtree of the heavy child {c0#1}:\n\n' +
          '| Imbalance | Fix |\n|---|---|\n| Left-Left, Right-Right | single rotation |\n| Left-Right, Right-Left | double rotation |\n\n' +
          '**10, 20, 15:** after inserting 15, node 10 has an empty left subtree and a right subtree of height 2, so it is unbalanced. Its heavy child is 20 (right), and 15 is in 20\'s **left** subtree. That is the Right-Left case, so you need a double rotation {c1#1}.\n\n' +
          '1. Rotate right at 20. Now 10 → 15 → 20 is a straight right chain.\n' +
          '2. Rotate left at 10. Now 15 is the root, with children 10 and 20.\n\n' +
          'A single left rotation at 10 would leave 15 on the wrong side. Always recompute heights bottom-up and fix the lowest unbalanced node first {c1#1}. After an insert, at most one place needs fixing {c1#1}.',
      },
      { by: 's44', min: 9, text: 'Ahh I was only rotating at 10. Got it now' },
      { by: 'ta3', min: 15, react: '✍️', text: 'Classic mistake. Write the heights next to each node after every step and the case becomes obvious.' },
    ],
  },
  {
    key: 'doubt-hash-o1',
    channel: 'doubts',
    start: { daysAgo: 5, at: '21:10' },
    lines: [
      {
        by: 's21',
        min: 0,
        key: 'doubt-hash-q',
        text: '{@teaching-assistant} is hash table lookup O(1) or not? My friend says it is O(n) in the worst case.',
      },
      {
        by: 'teaching-assistant',
        min: 1,
        run: {
          reasoning:
            'Lecture 4 addressed this directly: expected cost with chaining, adversarial keys and universal hashing, and the expected versus worst-case distinction. I will cite those transcript segments.',
          tools: [{ t: 'transcript', lecture: 4, segments: [5, 11, 18] }],
        },
        text:
          'You are both right, because you are talking about different bounds.\n\n' +
          '- **Expected:** with chaining and a good hash function, the expected chain length is α = n/m, so a search costs O(1 + α). Keep α bounded by a constant and that is O(1) {c0#1}.\n' +
          '- **Worst case:** if every key lands in the same slot, one chain holds all n keys and a lookup is Θ(n) {c0#1}.\n\n' +
          'That worst case is not just theoretical. If the hash function is fixed and public, an attacker can choose keys that all collide. Universal hashing defends against this: pick the function at random when the table is created, so any two distinct keys collide with probability at most 1/m {c0#1}.\n\n' +
          'In the midterm, write "expected O(1)" and state the assumption (a good or random hash function). Prof asked for this distinction explicitly {c0#1}.',
      },
      { by: 's21', min: 7, text: 'So "expected O(1)" in every answer. Noted.' },
      { by: 'ta1', min: 12, react: '👍', text: 'Yes, and the assumption behind it.' },
    ],
  },
  {
    key: 'doubt-open-addressing',
    channel: 'doubts',
    start: { daysAgo: 4, at: '20:00' },
    lines: [
      {
        by: 's48',
        min: 0,
        key: 'doubt-open-addressing-q',
        text: '{@xyne} chaining vs open addressing, which one is better? And why does deleting in open addressing need tombstones?',
      },
      {
        by: 'xyne',
        min: 2,
        run: {
          reasoning:
            'Both parts were covered in lecture 4: the two collision strategies, load factor, linear probing with clustering, and deletion with tombstones. Meeting insights over lecture 4 should return those segments. I will compare the two in a table and give a small example for tombstones.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'chaining open addressing linear probing tombstone delete',
              hits: [{ lecture: 4, segments: [4, 5, 12, 14] }],
            },
          ],
        },
        text:
          'Neither is better everywhere. Lecture 4 compared them {c0#1}:\n\n' +
          '| | Chaining | Open addressing (linear probing) |\n|---|---|---|\n' +
          '| Where collisions go | a list per slot | next free slot in the table |\n' +
          '| Load factor | α can exceed 1; search O(1 + α) expected | keep α below about 0.7 |\n' +
          '| Strength | simple, deletes are easy | cache-friendly |\n' +
          '| Weakness | pointer chasing | primary clustering |\n\n' +
          '**Why tombstones:** search follows the probe sequence until it hits an **empty** slot. Say keys x and y hash to slot 3: x sits in slot 3, y was pushed to slot 4. If you delete x by emptying slot 3, a search for y stops at slot 3 and wrongly reports "not found". A tombstone marks slot 3 as deleted: search skips over it, and a later insert can reuse it {c0#1}.\n\n' +
          'Practice paper Q4 asks exactly the "why", so the slot 3 / slot 4 example is a good one to write down.',
      },
      { by: 'ta5', min: 11, text: 'Good answer. In the exam, one concrete probe example like that earns more than a paragraph of theory.' },
      { by: 's48', min: 14, react: '🙌', text: 'Thanks!' },
    ],
  },

  // ───────────────────────────── lectures ─────────────────────────────
  {
    key: 'lecture-1',
    channel: 'lectures',
    start: { lecture: 1 },
    lines: [
      { by: 's12', min: 3, text: 'The million vs twenty comparisons example really stuck with me 😄' },
      { by: 's7', min: 8, text: '{@teaching-assistant} what do c and n0 actually do in the Big-O definition? Why do we need both?' },
      {
        by: 'teaching-assistant',
        min: 9,
        run: {
          reasoning:
            'The formal definition and the worked example with c = 10 and n0 = 1 are in lecture 1. I will cite those transcript segments and explain the role of each constant, with one extra example where n0 has to be larger than 1.',
          tools: [{ t: 'transcript', lecture: 1, segments: [8, 9] }],
        },
        text:
          'The definition from class: f(n) is O(g(n)) if there are constants c and n0 such that f(n) ≤ c·g(n) for every n ≥ n0 {c0#1}. Each constant does a different job:\n\n' +
          '- **c absorbs constant factors.** 3n² is not ≤ n², but it is ≤ 10n². Without c, multiplying by a constant would change the class.\n' +
          '- **n0 lets you ignore small inputs.** We only care about growth, so the inequality only has to hold from some point on.\n\n' +
          'In the class example, 3n² + 5n + 2 ≤ 3n² + 5n² + 2n² = 10n² for n ≥ 1, so c = 10 and n0 = 1 {c0#1}.\n\n' +
          'Here is a case where n0 matters: n + 100 ≤ 2n only once n ≥ 100. So n + 100 is O(n) with c = 2 and n0 = 100. Any valid pair is fine; you just have to state it and show the inequality.',
      },
      { by: 'ta2', min: 15, text: 'Good one. You will need to state c and n0 explicitly in PS1, so practise this.' },
      { by: 'coord', min: 40, text: '{@notes-maker} please make revision notes for today\'s lecture as a Markdown file, with a few practice questions at the end.' },
      {
        by: 'notes-maker',
        min: 42,
        files: ['notesL1'],
        run: {
          reasoning:
            'The detailed summary canvas for lecture 1 has the structure: definitions, worked example, growth ladder and loop patterns. I will check the transcript for the exact example, the log-base argument and the loop discussion, then write Markdown notes with practice questions and hidden answers.',
          tools: [
            { t: 'read-canvas', lecture: 1 },
            { t: 'transcript', lecture: 1, segments: [8, 9, 14, 16, 18] },
            { t: 'write', file: 'notesL1' },
          ],
        },
        text:
          'Revision notes for lecture 1 are attached as **CS201_L1_Asymptotics_Notes.md**. They follow the lecture\'s detailed summary {c0#1}:\n\n' +
          '1. **Why asymptotics:** linear search vs binary search.\n' +
          '2. **Definitions:** a table of O, Ω and Θ with the formal conditions, and the worked example 3n² + 5n + 2 ≤ 10n² for n ≥ 1 {c1#1}. It also explains why the same function is not O(n).\n' +
          '3. **Growth-rate ladder** from 1 to n!, and why the log base does not matter {c1#1}.\n' +
          '4. **Loop patterns:** single loop, nested loops, and the doubling loop that runs log n times {c1#1}.\n' +
          '5. **Exam tips:** give Θ when asked for a tight bound, and always state c and n0.\n' +
          '6. **Three practice questions,** with answers in a collapsed section so you can try them first.',
      },
      { by: 's31', min: 55, react: '🙌', text: 'These are great, thank you!' },
    ],
  },
  {
    key: 'lecture-2',
    channel: 'lectures',
    start: { lecture: 2 },
    lines: [
      { by: 's40', min: 4, text: '{@teaching-assistant} why is log(n!) = Θ(n log n)? It went by fast in the lower-bound part.' },
      {
        by: 'teaching-assistant',
        min: 5,
        run: {
          reasoning:
            'The lower-bound argument is in segment 16 of lecture 2. The student needs the missing step: bounding log(n!) from both sides. I will cite the segment for the decision-tree setup and give the two elementary bounds.',
          tools: [{ t: 'transcript', lecture: 2, segments: [16] }],
        },
        text:
          'In class: a comparison sort is a decision tree with at least n! leaves (one per ordering), so its height is at least log(n!), and log(n!) is Θ(n log n) {c0#1}. Here is the missing step, both directions:\n\n' +
          '**Upper bound.** n! = 1·2·…·n ≤ n·n·…·n = nⁿ, so log(n!) ≤ n log n.\n\n' +
          '**Lower bound.** Keep only the largest half of the factors: the top n/2 factors are each at least n/2, so n! ≥ (n/2)^(n/2). Then log(n!) ≥ (n/2)·log(n/2), which is Ω(n log n).\n\n' +
          'Together, log(n!) = Θ(n log n). Since the tree\'s height is the worst-case number of comparisons, every comparison sort needs Ω(n log n) comparisons. Merge sort makes O(n log n), which is why Prof called it asymptotically optimal {c0#1}.',
      },
      { by: 's16', min: 12, text: 'The recursion tree finally clicked for me today' },
      { by: 'coord', min: 30, text: '{@xyne} can you pull together what students need from lectures 1 and 2 for PS1? I\'ll pin it in the thread.' },
      {
        by: 'xyne',
        min: 32,
        run: {
          reasoning:
            'PS1 covers lectures 1 and 2. Meeting insights across both lectures should return the Big-O definition and example, the L\'Hôpital tip for PS1, the master theorem, the three-level check and the PS1 announcement. I will organise them by the skill each PS1 question needs.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'Problem Set 1 Big-O definition master theorem recursion tree',
              hits: [
                { lecture: 1, segments: [8, 9, 17] },
                { lecture: 2, segments: [8, 11, 17] },
              ],
            },
          ],
        },
        text:
          '**PS1 essentials from lectures 1 and 2**\n\n' +
          'PS1 covers lectures 1 and 2 and is due next Friday at midnight {c0#2}.\n\n' +
          '**From lecture 1**\n' +
          '- The formal Big-O definition: find constants c and n0 with f(n) ≤ c·g(n) for all n ≥ n0 {c0#1}.\n' +
          '- The worked example 3n² + 5n + 2 ≤ 10n² for n ≥ 1 is the template for any "prove from the definition" question {c0#1}.\n' +
          '- Revise L\'Hôpital\'s rule: one question asks you to order growth rates using limits {c0#1}.\n\n' +
          '**From lecture 2**\n' +
          '- Master theorem: compare f(n) with n^(log_b a) to pick the case {c0#2}.\n' +
          '- Arjun\'s three-level check: write out the work at the first three levels of the recursion tree. Equal means case 2, shrinking means case 3, growing means case 1 {c0#2}. It also works for recurrences the master theorem cannot handle directly.',
      },
      { by: 'ta1', min: 38, react: '📌', text: 'Pinned. Thanks!' },
    ],
  },
  {
    key: 'lecture-3',
    channel: 'lectures',
    start: { lecture: 3 },
    lines: [
      { by: 's51', min: 5, text: 'Hoare partition is so much more confusing than Lomuto 😵' },
      { by: 'ta2', min: 11, text: 'Trace both on a small array like 3, 7, 1, 5, 2 by hand once. The PS2 coding part makes you implement both anyway.' },
      {
        by: 's12',
        min: 20,
        text: '{@notes-maker} can you make an HTML page comparing insertion sort, merge sort and quicksort from lectures 2 and 3? Best, average and worst case, space and stability.',
      },
      {
        by: 'notes-maker',
        min: 22,
        files: ['sortingHtml'],
        run: {
          reasoning:
            'Insertion sort, merge sort and the lower bound are in the lecture 2 canvas; quicksort cases, partition schemes and three-way partitioning are in the lecture 3 canvas. I will read both and write one HTML comparison page with a complexity table, the recurrences and the partition schemes.',
          tools: [
            { t: 'read-canvas', lecture: 2 },
            { t: 'read-canvas', lecture: 3 },
            { t: 'write', file: 'sortingHtml' },
          ],
        },
        text:
          'Here is **CS201_Sorting_Comparison.html**, built from the lecture 2 and 3 summaries:\n\n' +
          '- **Comparison table:** best, average and worst case, extra space, stability and when to use each. It covers insertion sort, merge sort and randomized quicksort {c0#1}{c1#1}.\n' +
          '- **Recurrence cards:** merge sort 2T(n/2) + Θ(n) → Θ(n log n) {c0#1}; quicksort worst case T(n−1) + Θ(n) → Θ(n²); and the 90/10 split, which is still Θ(n log n) {c1#1}.\n' +
          '- **Lower bound:** why every comparison sort needs Ω(n log n) comparisons {c0#1}.\n' +
          '- **Partition schemes:** Lomuto vs Hoare, which does about 3× fewer swaps, plus three-way partitioning for duplicate keys {c1#1}.\n\n' +
          'Merge sort is the only stable one of the two n log n sorts. Quicksort is in place but not stable {c0#1}{c1#1}.',
      },
      { by: 's26', min: 30, react: '🔥', text: 'Bookmarking this for the midterm' },
    ],
  },
  {
    key: 'lecture-4',
    channel: 'lectures',
    start: { lecture: 4 },
    lines: [
      { by: 's37', min: 6, text: '{@teaching-assistant} how is an insert O(1) amortized if one insert can trigger an O(n) rehash?' },
      {
        by: 'teaching-assistant',
        min: 7,
        run: {
          reasoning:
            'This is the table-doubling argument, and Vikram said in lecture that it is exactly PS2 question 3. I will cite the two segments, explain what amortized means and give a direction for the proof without writing it out.',
          tools: [{ t: 'transcript', lecture: 4, segments: [7, 8] }],
        },
        text:
          'Good question. It is also PS2 question 3 {c0#1}, so I\'ll explain the idea and leave the proof to you.\n\n' +
          '**What amortized means:** you bound the **total** cost of a whole sequence of n inserts, then divide by n. A single insert can still be expensive.\n\n' +
          '**The idea from class:** when α gets too large, the table doubles and everything is rehashed, which costs O(n). But this happens rarely, so the total stays linear, the same argument as for dynamic arrays {c0#1}.\n\n' +
          '**How to set up the proof yourself:**\n' +
          '1. Which insert numbers trigger a rehash, if the table doubles each time?\n' +
          '2. How many items get rehashed at each of those moments?\n' +
          '3. Add those costs up. What kind of series is it, and what is its sum bounded by?\n\n' +
          'Add the O(1) cost of the ordinary inserts and divide by n.',
      },
      { by: 's37', min: 14, text: 'Ok, a geometric series… I think I see it. Thanks!' },
      {
        by: 'coord',
        min: 45,
        text: '{@xyne} what did lectures 3 and 4 say about PS2: release, scope, and anything flagged as a PS2 question? I want the announcement to match.',
      },
      {
        by: 'xyne',
        min: 47,
        run: {
          reasoning:
            'PS2 was mentioned by Sneha in lecture 3 and by Vikram and Rohan in lecture 4. Meeting insights across both lectures should find the release timing, the scope, the coding task and the question tied to table doubling.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'PS2 release due date coding part question',
              hits: [
                { lecture: 3, segments: [14] },
                { lecture: 4, segments: [8, 15] },
              ],
            },
          ],
        },
        text:
          'Everything said about PS2 in the two lectures:\n\n' +
          '| | What was said | Where |\n|---|---|---|\n' +
          '| Scope | Sorting and hashing | {c0#1}{c0#2} |\n' +
          '| Release | After lecture 4: "out tonight" | {c0#1}{c0#2} |\n' +
          '| Due | A week from Friday | {c0#2} |\n' +
          '| Coding part | Implement both partition schemes, Lomuto and Hoare | {c0#1} |\n' +
          '| Flagged question | Q3 is the amortized table-doubling argument | {c0#2} |\n\n' +
          'For the announcement: say it covers lectures 3 and 4, give the due date as a week from Friday, and mention the coding part, so nobody is surprised by it. Lecture 4 also said Q3 builds directly on the doubling argument from class, so pointing students to that segment of the recording would help.',
      },
      { by: 'ta1', min: 55, react: '✅', text: 'Perfect, posting it now.' },
    ],
  },
  {
    key: 'lecture-5',
    channel: 'lectures',
    start: { lecture: 5 },
    lines: [
      {
        by: 's57',
        min: 4,
        text: '{@xyne} AVL vs B-tree vs skip list: when would I use which? They all give log n.',
      },
      {
        by: 'xyne',
        min: 6,
        run: {
          reasoning:
            'All three structures and the practical advice about library maps were covered in lecture 5. Meeting insights over lecture 5 should return the AVL invariant, the B-tree motivation, skip lists and the library recommendation. A comparison table fits the question.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'AVL B-tree skip list when to use',
              hits: [{ lecture: 5, segments: [5, 9, 11, 14] }],
            },
          ],
        },
        text:
          'They all give O(log n), but each is designed for a different setting:\n\n' +
          '| Structure | How it stays shallow | Best for |\n|---|---|---|\n' +
          '| AVL tree | subtree heights differ by at most 1, so height ≤ ~1.44 log n | in-memory maps with worst-case guarantees {c0#1} |\n' +
          '| B-tree | hundreds of keys per node, branching ~500 means 10⁹ keys at height 4 | data on disk, database indexes {c0#1} |\n' +
          '| Skip list | random promotion to express lanes with probability ½ | in-memory sorted sets, simple to implement (Redis uses them) {c0#1} |\n\n' +
          'AVL and B-trees give **worst-case** O(log n). A skip list gives **expected** O(log n), because it relies on randomness.\n\n' +
          'In your own code, use the language library: Java TreeMap and C++ std::map are red-black trees. For the course, what matters is that you can explain the invariant, the height bound and the rotations {c0#1}.',
      },
      { by: 's44', min: 20, text: '{@notes-maker} flashcards for today\'s lecture please! Q&A style, Markdown.' },
      {
        by: 'notes-maker',
        min: 22,
        files: ['treeFlashcards'],
        run: {
          reasoning:
            'The lecture 5 canvas covers BST costs, the AVL invariant and rotation cases, B-trees, skip lists and red-black trees. The opening segment links back to hash tables and order queries, which makes a good closing card. I will write ten Q&A flashcards in Markdown.',
          tools: [
            { t: 'read-canvas', lecture: 5 },
            { t: 'transcript', lecture: 5, segments: [1, 7] },
            { t: 'write', file: 'treeFlashcards' },
          ],
        },
        text:
          'Done: **CS201_Trees_Flashcards.md**, ten question-and-answer cards covering lecture 5:\n\n' +
          '- **Q1 to Q2:** BST operations cost O(h), and sorted inserts make h = n {c0#1}.\n' +
          '- **Q3 to Q6:** the AVL invariant, the ~1.44 log n height bound, which cases need a double rotation, and why one insert needs at most one fix {c0#1}{c1#1}.\n' +
          '- **Q7:** why B-trees suit databases, using the "10⁹ keys at height 4" example {c0#1}.\n' +
          '- **Q8:** how skip lists get expected O(log n) {c0#1}.\n' +
          '- **Q9:** what Java TreeMap and C++ std::map use {c0#1}.\n' +
          '- **Q10:** hash table or BST for "next larger key"? This ties back to the lecture\'s opening point, that hash tables cannot answer order queries {c1#1}.\n\n' +
          'Cover the answers and test yourself. Q5 and Q6 are the ones most likely to come up when drawing AVL trees in the midterm.',
      },
      { by: 's3', min: 50, key: 'l5-avl-midterm', text: 'Will drawing AVL trees after inserts definitely be on the midterm?' },
      { by: 'ta3', min: 58, text: 'Yes, expect a sequence of inserts where you draw the tree after each rotation.' },
    ],
  },
  {
    key: 'lecture-6',
    channel: 'lectures',
    start: { lecture: 6 },
    lines: [
      { by: 's17', min: 4, key: 'l6-dijkstra-midterm', text: 'Is Dijkstra on the midterm? I dropped off near the end.' },
      { by: 'ta5', min: 7, text: 'No. Only BFS and DFS from today. Dijkstra and Bellman-Ford are for the final.' },
      { by: 's11', min: 12, text: '{@teaching-assistant} for topological sort, why reverse finishing order, and why does it only work on DAGs?' },
      {
        by: 'teaching-assistant',
        min: 13,
        run: {
          reasoning:
            'Segments 6 and 7 of lecture 6 cover DFS applications and Fatima\'s topological sort tip. I will cite them and add the finishing-time argument for one edge, which explains both the reversal and the DAG restriction.',
          tools: [{ t: 'transcript', lecture: 6, segments: [6, 7] }],
        },
        text:
          'The rule from class: run DFS and output the vertices in reverse order of finishing time. It only works on directed acyclic graphs {c0#1}.\n\n' +
          '**Why reverse finishing order.** Take any edge u → v in a DAG.\n' +
          '- If DFS visits u first, it explores v from u, so v finishes before u.\n' +
          '- If v is visited first, u cannot be reached from v (that would be a cycle), so v finishes before u is even started.\n\n' +
          'Either way, v finishes before u. Reversing the finishing order puts u before v, which is exactly what a topological order needs.\n\n' +
          '**Why only DAGs.** With a cycle u → … → u, u would have to come before itself, so no valid order exists. DFS detects this as a back edge to a vertex that is still on the recursion stack. Cycle detection is one of the linear-time DFS applications from Tarjan\'s paper {c0#1}. Running "topological sort" on a graph with a cycle is the typical midterm trap {c0#1}.',
      },
      { by: 's24', min: 25, text: '{@notes-maker} can you make a step-by-step trace of the Dijkstra example from class, as a table?' },
      {
        by: 'notes-maker',
        min: 27,
        files: ['dijkstraTrace'],
        run: {
          reasoning:
            'The worked example is in segments 14 to 16 of lecture 6, and the algorithm, its cost and the negative-edge caveat are in segments 9, 10 and 12. Meeting insights gives me all of them in one call. I will write a Markdown trace with one row per extract-min.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'Dijkstra example A B C D relax extract-min',
              hits: [{ lecture: 6, segments: [9, 10, 12, 14, 16] }],
            },
            { t: 'write', file: 'dijkstraTrace' },
          ],
        },
        text:
          'Here is **CS201_Dijkstra_Trace.md**, the class example traced step by step {c0#1}:\n\n' +
          '- **Graph:** A→B (4), A→C (1), C→B (2), B→D (1), source A.\n' +
          '- **Trace table:** one row per extract-min, with the finalised distance, every relaxation and the priority queue afterwards. B first gets 4 from the direct edge, then drops to 3 when C is finalised {c0#1}.\n' +
          '- **Result:** A→C→B costs 3 and A→C→B→D costs 4. The direct edge A→B is never part of a shortest path {c0#1}.\n' +
          '- **Cost:** O((V + E) log V) with a binary heap {c0#1}.\n' +
          '- **Caveat:** Dijkstra fails with negative edges, because a finalised vertex is never revisited. Use Bellman-Ford, O(VE) {c0#1}.\n\n' +
          'Reminder: Dijkstra is for the final, not the midterm.',
      },
      { by: 's24', min: 35, react: '🙏', text: 'Perfect, saving this for the final 😅' },
    ],
  },

  // ───────────────────────────── ta-room ─────────────────────────────
  {
    key: 'ta-grading-ps1',
    channel: 'ta-room',
    start: { daysAgo: 13, at: '11:00' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        text:
          'PS1 is closed: 57 of 60 submitted, 3 used a late day. Proposed split:\n\n' +
          'Q1 and Q2: {@ta2}. Q3: {@ta3}. Q4: {@ta4}. Q5 and the bonus: {@ta5}. I will handle regrade requests. Rubric draft tonight, marks back by Wednesday.',
      },
      { by: 'ta2', min: 9, react: '👍', text: 'Works for me.' },
      { by: 'ta4', min: 21, text: 'Q4: a lot of people name case 3 but never check the regularity condition. Deduct 1 mark?' },
      { by: 'prof', min: 35, text: 'Yes, 1 mark, provided the case and the final bound are right. The question asks for the check explicitly.' },
      { by: 'ta5', min: 48, text: 'Q5: several recursion trees stop at two levels. I will give partial credit if the per-level work is right.' },
      { by: 'coord', min: 62, text: 'I will publish the grades as soon as all five sections are in the sheet.' },
    ],
  },
  {
    key: 'ta-review-session',
    channel: 'ta-room',
    start: { daysAgo: 5, at: '16:00' },
    lines: [
      {
        by: 'ta1',
        min: 0,
        text:
          'Midterm review session: Sunday 4 to 6 PM, Lab 3. Suggested split, 25 minutes each:\n\n' +
          '{@ta2} recurrences and the master theorem. {@ta5} hashing. {@ta3} AVL inserts. {@ta4} BFS and DFS.',
      },
      { by: 'prof', min: 14, text: 'Use the practice paper as the backbone. And no Dijkstra, please, or people will think it is on the paper.' },
      { by: 'ta3', min: 23, text: 'I will do the AVL sequence from the practice paper live on the board.' },
      { by: 'coord', min: 31, react: '✅', text: 'Lab 3 is booked. I will put it in the Friday reminder in {#announcements}.' },
    ],
  },
  {
    key: 'ta-midterm-paper',
    channel: 'ta-room',
    start: { daysAgo: 4, at: '12:00' },
    lines: [
      {
        by: 'prof',
        min: 0,
        text: '{@group:tas} the draft midterm paper is in the staff folder. Please review it by Thursday. Check that every question is from lectures 1 to 5 or BFS/DFS, and that it fits in 90 minutes.',
      },
      { by: 'ta4', min: 95, text: 'Q6: the graph still has weight labels from an old version. Students will think it is a Dijkstra question. Remove them?' },
      { by: 'prof', min: 110, text: 'Yes, good catch.' },
      { by: 'ta3', min: 140, text: 'Q5: the AVL sequence triggers two double rotations. One is enough for the time we have. I will propose a shorter sequence.' },
      { by: 'ta2', min: 185, text: 'I timed myself: 62 minutes. Should be fine for 90.' },
      { by: 'coord', min: 210, text: 'Once it is final, I will print 65 copies (60 plus spares).' },
    ],
  },
  {
    key: 'ta-weekly-doubts',
    channel: 'ta-room',
    start: { daysAgo: 2, at: '11:00' },
    lines: [
      {
        by: 'coord',
        min: 0,
        text: '{@xyne} can you summarise the most common doubts students raised this week, in {#doubts} and the lecture threads? I want Sunday\'s review session to cover them.',
      },
      {
        by: 'xyne',
        min: 2,
        key: 'weekly-doubts-summary',
        run: {
          reasoning:
            'I need student questions from the last week across doubts and the lecture threads, so I will find and load the message search tool first. One search over the doubts channel and one over the lectures channel should cover it. Then I will group the questions by topic and suggest what the review session should stress.',
          tools: [
            { t: 'search-tools', query: 'search messages in channels' },
            { t: 'load-tools', names: ['spaces-vespa-search'] },
            {
              t: 'search',
              query: 'midterm doubt question',
              channel: 'doubts',
              hits: ['doubt-bfs-weighted-q', 'doubt-avl-q', 'doubt-hash-q', 'doubt-open-addressing-q'],
            },
            {
              t: 'search',
              query: 'midterm question',
              channel: 'lectures',
              hits: ['l6-dijkstra-midterm', 'l5-avl-midterm'],
            },
          ],
        },
        text:
          'This week\'s doubts cluster into four topics:\n\n' +
          '1. **Hashing (2 threads).** Is lookup really O(1) or O(n) in the worst case {c2#3}? And chaining vs open addressing, including why deletes need tombstones {c2#4}. The underlying gap is the difference between expected and worst-case bounds.\n' +
          '2. **AVL trees (2 questions).** When to use a double rotation (the 10, 20, 15 case) {c2#2}, and whether drawing trees after inserts is on the midterm {c3#2}.\n' +
          '3. **Graphs: BFS on weighted graphs.** Why BFS fails once edges have weights {c2#1}.\n' +
          '4. **Midterm scope.** Whether Dijkstra is on the paper {c3#1}. Answered as no, but it keeps coming up.\n\n' +
          '**Suggestions for Sunday:**\n' +
          '- Hashing: one probe-sequence example with a delete and a search.\n' +
          '- AVL: one Left-Right or Right-Left case drawn live.\n' +
          '- Graphs: say "no Dijkstra" out loud at the start of the graphs segment.\n\n' +
          'Recurrences and asymptotics did not come up this week.',
      },
      { by: 'ta1', min: 10, text: 'Matches what I see in office hours, especially the expected vs worst case confusion.' },
      {
        by: 'coord',
        min: 15,
        text: '{@notes-maker} please turn this into a student-facing midterm FAQ as an HTML page: logistics first, then these doubts, with answers from the lecture summaries.',
      },
      {
        by: 'notes-maker',
        min: 17,
        files: ['faqHtml'],
        run: {
          reasoning:
            'Xyne\'s summary in this thread gives the list of doubts. The answers and the logistics should come from the lectures, so I will pull the relevant segments from lectures 1, 2, 4, 5 and 6 with meeting insights. I will add O vs Θ and master theorem entries too, since they are perennial exam questions, and write a single HTML FAQ.',
          tools: [
            { t: 'thread', thread: 'ta-weekly-doubts' },
            {
              t: 'meeting-insights',
              query: 'midterm logistics expected O(1) open addressing AVL rotations BFS weighted O vs Theta master theorem',
              hits: [
                { lecture: 1, segments: [11, 13] },
                { lecture: 2, segments: [8, 11] },
                { lecture: 4, segments: [12, 14, 18] },
                { lecture: 5, segments: [7, 8, 15, 17] },
                { lecture: 6, segments: [3, 13, 14] },
              ],
            },
            { t: 'write', file: 'faqHtml' },
          ],
        },
        text:
          'The FAQ is attached as **CS201_Midterm_FAQ.html**.\n\n' +
          '**Logistics table:** Tuesday, main hall, lectures 1 to 5 plus BFS and DFS, Dijkstra and Bellman-Ford excluded, closed book with one handwritten A4 sheet {c1#4}{c1#5}.\n\n' +
          '**Top doubts,** in the order Xyne found them {c0#2}, each as a collapsible answer:\n' +
          '- Is hashing always O(1)? Expected, not worst case {c1#3}.\n' +
          '- Chaining vs open addressing, and tombstones {c1#3}.\n' +
          '- AVL inserts without mistakes: fix the lowest unbalanced node, single vs double rotation {c1#4}.\n' +
          '- Why not BFS for weighted graphs, using the A→C→B example {c1#5}.\n\n' +
          'I also added two entries that come up every exam even though they were not raised this week: O vs Θ in answers {c1#1}, and how to pick the master theorem case with the three-level check {c1#2}.\n\n' +
          'The 10:00 start time comes from the announcement rather than the lectures, so please keep the two consistent if anything changes.',
      },
      { by: 'ta2', min: 25, react: '🔥', text: 'Love it. Let\'s share it with students after the review session.' },
    ],
  },

  // ─────────────────────────── one-nighter ───────────────────────────
  {
    key: 'night-cheatsheet',
    channel: 'one-nighter',
    start: { daysAgo: 1, at: '22:30' },
    lines: [
      { by: 's2', min: 0, text: 'One-nighter mode activated 🌙 three nights early this time. I have not touched graphs yet.' },
      { by: 's10', min: 3, text: 'Same. The A4 sheet is my whole plan' },
      {
        by: 's34',
        min: 6,
        text: '{@notes-maker} can you make a one-page cheat sheet covering all six lectures? Dense, exam style, HTML so I can print it.',
      },
      {
        by: 'notes-maker',
        min: 8,
        files: ['cheatsheetHtml'],
        run: {
          reasoning:
            'A cheat sheet across all six lectures needs the key results of each one, so meeting insights over lectures 1 to 6 is the efficient source. I will include the midterm scope from lectures 5 and 6, and point out that the allowed A4 sheet must be handwritten. Then I will write one dense HTML page with a card per lecture.',
          tools: [
            {
              t: 'meeting-insights',
              query: 'key definitions results complexities per lecture midterm',
              hits: [
                { lecture: 1, segments: [8, 14, 16, 18] },
                { lecture: 2, segments: [8, 13, 16] },
                { lecture: 3, segments: [4, 7, 9, 11, 15] },
                { lecture: 4, segments: [5, 7, 11, 12, 14, 18] },
                { lecture: 5, segments: [2, 4, 5, 7, 9, 11, 15, 17] },
                { lecture: 6, segments: [2, 3, 6, 7, 10, 12, 13] },
              ],
            },
            { t: 'write', file: 'cheatsheetHtml' },
          ],
        },
        text:
          'Here is **CS201_Midterm_Cheat_Sheet.html**, one printable page with a card per lecture:\n\n' +
          '- **L1:** the Big-O definition, the growth ladder, why the log base is irrelevant, and the doubling loop {c0#1}.\n' +
          '- **L2:** the master theorem cases, merge sort being stable but not in place, and the Ω(n log n) lower bound {c0#2}.\n' +
          '- **L3:** quicksort worst vs randomized expected time, Hoare vs Lomuto, and 3-way partitioning {c0#3}.\n' +
          '- **L4:** load factor, amortized doubling, universal hashing, probing with tombstones, and "expected, not worst case" {c0#4}.\n' +
          '- **L5:** O(h) BST operations, the AVL invariant and rotations, B-trees and skip lists {c0#5}.\n' +
          '- **L6:** BFS and DFS uses, topological sort, and Dijkstra marked as not on the midterm {c0#6}.\n\n' +
          'One catch: the A4 sheet allowed in the exam must be **handwritten** {c0#5}. You can\'t take this printout in, but copying it out by hand is good revision.',
      },
      { by: 's2', min: 14, text: 'Handwritten 😭 ok, copying it out tomorrow' },
      { by: 's47', min: 20, react: '😂', text: 'Writing it out by hand is basically revision anyway' },
    ],
  },
  {
    key: 'night-recurrences',
    channel: 'one-nighter',
    start: { daysAgo: 1, at: '23:10' },
    lines: [
      {
        by: 's10',
        min: 0,
        text: 'Practice paper Q2, T(n) = 4T(n/2) + n². I get n² log n but my friend says n². Who is right? {@teaching-assistant}',
      },
      {
        by: 'teaching-assistant',
        min: 2,
        run: {
          reasoning:
            'This is the ungraded practice paper, so I can walk through the method fully. I will read Q2 from the paper and use the lecture 2 master theorem segment and Arjun\'s three-level check to justify the case.',
          tools: [
            { t: 'fetch-file', file: 'midtermPractice' },
            { t: 'transcript', lecture: 2, segments: [8, 11] },
          ],
        },
        text:
          'You are right: Θ(n² log n). This is the practice paper, not a graded set, so here is the full reasoning for Q2\'s first recurrence {c0#1}.\n\n' +
          '**Master theorem:** a = 4, b = 2, so n^(log_b a) = n^(log₂ 4) = n². f(n) = n² is equal to it, so this is case 2, and the answer gets an extra log factor: Θ(n² log n) {c1#1}.\n\n' +
          '**Three-level check** {c1#1}:\n\n' +
          '| Level | Nodes | Size | Work |\n|---|---|---|---|\n| 0 | 1 | n | n² |\n| 1 | 4 | n/2 | 4·(n/2)² = n² |\n| 2 | 16 | n/4 | 16·(n/4)² = n² |\n\n' +
          'The work is equal at every level, and there are log₂ n levels, so the total is n² log n. Dropping the log would only be right if the work shrank down the tree (case 3); here it stays the same at every level.\n\n' +
          'Try the second one, T(n) = 2T(n/2) + 1, the same way.',
      },
      { by: 's10', min: 8, react: '🎉', text: 'YES. And the second one grows per level, so case 1?' },
      { by: 's58', min: 12, text: 'Yep, n^(log₂ 2) = n beats 1, so Θ(n). I checked it the same way' },
      { by: 's2', min: 40, text: 'Ok everyone sleep. Exam is Tuesday, not tomorrow 😴' },
    ],
  },
];
