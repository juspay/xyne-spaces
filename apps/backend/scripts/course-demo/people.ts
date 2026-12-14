/**
 * The people of the CS201 demo workspace.
 *
 * Everyone here is fictional. The course co-ordinator is not listed: that is the real account
 * running the seed (COURSE_OWNER_EMAIL), which becomes the workspace owner.
 *
 * A person is referred to across the content by a short key:
 *   'prof'          the professor
 *   'coord'         the course co-ordinator (the seeding user)
 *   'ta1' … 'ta5'   the teaching assistants
 *   's1' … 's60'    the students
 */

export type PersonKey = 'prof' | 'coord' | `ta${number}` | `s${number}`;

export type Person = {
  key: PersonKey;
  name: string;
  /** Local part of the email; the domain comes from COURSE_EMAIL_DOMAIN. */
  handle: string;
  title: string;
  group: 'Professor' | 'Teaching Assistants' | 'Students';
};

export const PROFESSOR: Person = {
  key: 'prof',
  name: 'Dr. Ananya Krishnan',
  handle: 'ananya.krishnan',
  title: 'Associate Professor, Computer Science',
  group: 'Professor',
};

export const TAS: Person[] = [
  { key: 'ta1', name: 'Rohan Mehta', handle: 'rohan.mehta', title: 'Head TA (PhD, Algorithms)', group: 'Teaching Assistants' },
  { key: 'ta2', name: 'Sneha Kulkarni', handle: 'sneha.kulkarni', title: 'TA (MTech)', group: 'Teaching Assistants' },
  { key: 'ta3', name: 'Arjun Nair', handle: 'arjun.nair', title: 'TA (MTech)', group: 'Teaching Assistants' },
  { key: 'ta4', name: 'Fatima Sheikh', handle: 'fatima.sheikh', title: 'TA (PhD, Graph Theory)', group: 'Teaching Assistants' },
  { key: 'ta5', name: 'Vikram Iyer', handle: 'vikram.iyer', title: 'TA (MTech)', group: 'Teaching Assistants' },
];

const STUDENT_NAMES = [
  'Aarav Sharma', 'Diya Patel', 'Kabir Singh', 'Ishita Reddy', 'Vihaan Gupta', 'Ananya Joshi',
  'Aditya Rao', 'Meera Pillai', 'Reyansh Das', 'Saanvi Menon', 'Arnav Bose', 'Kavya Nair',
  'Dhruv Malhotra', 'Riya Chatterjee', 'Krishna Iyer', 'Tanvi Deshpande', 'Ayaan Khan', 'Nisha Verma',
  'Siddharth Jain', 'Pooja Banerjee', 'Yash Agarwal', 'Aditi Kulkarni', 'Rahul Saxena', 'Sneha Ghosh',
  'Harsh Vardhan', 'Priya Raman', 'Karan Thakur', 'Neha Bhatt', 'Arjun Mishra', 'Lavanya Subramanian',
  'Manav Kapoor', 'Shreya Sinha', 'Nikhil Hegde', 'Anjali Mukherjee', 'Rohit Pandey', 'Simran Kaur',
  'Varun Krishnan', 'Pallavi Joshi', 'Abhinav Tiwari', 'Zoya Siddiqui', 'Pranav Kumar', 'Divya Shetty',
  'Samarth Goyal', 'Tara Fernandes', 'Ishaan Chawla', 'Mehak Arora', 'Vivek Narayan', 'Sana Qureshi',
  'Omkar Patil', 'Ritika Dutta', 'Aniket Sawant', 'Gauri Kamath', 'Tejas Bhosale', 'Bhavya Rastogi',
  'Kunal Oberoi', 'Ira Sengupta', 'Devansh Mehra', 'Navya Prakash', 'Rudra Chauhan', 'Keerthi Vasan',
];

export const STUDENTS: Person[] = STUDENT_NAMES.map((name, i) => ({
  key: `s${i + 1}` as PersonKey,
  name,
  handle: name.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, '.'),
  title: `B.Tech CSE, Roll CS24B${String(i + 1).padStart(3, '0')}`,
  group: 'Students' as const,
}));

/** Everyone the seed creates (the co-ordinator already exists). */
export const SEEDED_PEOPLE: Person[] = [PROFESSOR, ...TAS, ...STUDENTS];

/** The three user groups; `alias` is what @-mentions use. */
export const USER_GROUPS = [
  { name: 'Professor', alias: 'professor', description: 'CS201 course instructor' },
  { name: 'Teaching Assistants', alias: 'tas', description: 'CS201 teaching assistants: doubts, grading, office hours' },
  { name: 'Students', alias: 'students', description: 'Students enrolled in CS201, Monsoon semester' },
] as const;

/** The students who join each lecture call (most of the class, a few missing each time). */
export function lectureAttendees(lecture: number): PersonKey[] {
  return STUDENTS.filter((_, i) => (i * 7 + lecture * 3) % 11 !== 0).map((s) => s.key);
}
