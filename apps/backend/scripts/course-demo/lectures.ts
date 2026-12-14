import type { PersonKey } from './people';

/**
 * Six short recorded lectures of CS201.
 *
 * Each transcript line becomes one entry of the raw JSONL transcript the transcription agent
 * writes. Consecutive lines by one speaker are always more than 30 s apart (or another speaker
 * sits between them), so production's consolidation step never merges two lines and segment N
 * of the formatted transcript is line N here. That is what makes every `[clf-N]` in the
 * summaries point at the right moment.
 */

export type TranscriptLine = { at: number; by: PersonKey; text: string };

export type Lecture = {
  n: number;
  title: string;
  /** Days before the seed runs; lectures are on Tuesdays and Thursdays, 10:00 IST. */
  daysAgo: number;
  durationSec: number;
  /** TAs on the call besides the professor. */
  tas: PersonKey[];
  labels: string[];
  transcript: TranscriptLine[];
  /** The short AI summary (call `aiSummary` and the bot's summary reply). */
  summary: string;
  /** The detailed summary canvas, in the default section template. */
  detailed: string;
};

export const LECTURES: Lecture[] = [
  {
    n: 1,
    title: 'Asymptotic analysis and Big-O notation',
    daysAgo: 24,
    durationSec: 905,
    tas: ['ta1', 'ta2'],
    labels: ['complexity', 'notation'],
    transcript: [
      { at: 0, by: 'prof', text: "Good morning everyone, and welcome to CS201, Data Structures and Algorithms. I'm Ananya Krishnan. This semester we learn to reason about how fast a program is, not by timing it on a laptop, but by counting how the work grows with the input size n." },
      { at: 48, by: 'prof', text: 'Quick logistics. Lectures are Tuesday and Thursday at ten, and the recording, transcript and summary land in the lectures channel automatically. Rohan is our head TA. Problem Set 1 goes out on Thursday.' },
      { at: 96, by: 'ta1', text: 'Office hours are Monday and Wednesday, five to six PM in Lab 3, and the doubts channel is always open. Tag the Teaching Assistant agent there if you want an answer at two in the morning.' },
      { at: 140, by: 'prof', text: 'Let us start with a puzzle. Linear search on an array of n elements. In the worst case, how many comparisons do we make?' },
      { at: 172, by: 's4', text: 'n comparisons, if the element is at the very end or not in the array at all.' },
      { at: 198, by: 'prof', text: 'Exactly. And binary search on a sorted array?' },
      { at: 226, by: 's12', text: 'About log base two of n, because every comparison halves the range.' },
      { at: 258, by: 'prof', text: "Right. For a million elements that's a million comparisons against about twenty. That gap is what asymptotic analysis captures. Formally, f of n is Big-O of g of n if there exist constants c and n-naught such that f of n is at most c times g of n for every n at least n-naught." },
      { at: 330, by: 'prof', text: 'Example: three n squared plus five n plus two. Take c equal to ten and n-naught equal to one. Then three n squared plus five n plus two is at most three n squared plus five n squared plus two n squared, which is ten n squared. So it is Big-O of n squared. Constants and lower-order terms do not matter.' },
      { at: 388, by: 's23', text: "Ma'am, then is it also Big-O of n cubed?" },
      { at: 412, by: 'prof', text: 'Yes. Big-O is only an upper bound, so n cubed is a valid but loose bound. That is why we also have Big-Omega for lower bounds, and Big-Theta when both hold. Three n squared plus five n plus two is Theta of n squared.' },
      { at: 470, by: 's7', text: 'So in the exam should we always write Theta?' },
      { at: 494, by: 'prof', text: 'When the question asks for a tight bound, yes. If it only says give an upper bound, Big-O is enough, but a tight answer always gets full marks.' },
      { at: 560, by: 'prof', text: 'Now the growth rates you must know, slowest to fastest: constant, log n, square root of n, n, n log n, n squared, n cubed, two to the n, and n factorial. At n equal to a million, n log n is about twenty million steps and n squared is a trillion.' },
      { at: 628, by: 's31', text: 'Why does the base of the logarithm not matter?' },
      { at: 652, by: 'prof', text: 'Because log base a of n equals log base b of n divided by log base b of a. That divisor is a constant, and Big-O ignores constant factors.' },
      { at: 716, by: 'ta2', text: "For PS1 question two you'll prove one of these orderings using limits, so revise L'Hôpital's rule before the weekend." },
      { at: 768, by: 'prof', text: 'Last idea for today: loops. A single loop to n is order n. Two nested loops to n are order n squared. A loop where i doubles every time, one, two, four, up to n, runs only log n times. On Thursday we analyse merge sort and solve our first recurrence.' },
      { at: 838, by: 's45', text: 'Will the recursion tree method be on the midterm?' },
      { at: 862, by: 'prof', text: 'Yes. Recurrences and the master theorem are core midterm topics. See you on Thursday.' },
    ],
    summary: `## Summary:
Dr. Ananya Krishnan opened CS201 with the course logistics and introduced asymptotic analysis as the way to compare algorithms by how their work grows, rather than by wall-clock time. The lecture covered the formal definition of Big-O, how Big-O, Big-Omega and Big-Theta differ, the standard ordering of growth rates, and how to read the cost of simple loops.

## Key outcomes:
1. Big-O was defined formally: f(n) = O(g(n)) when constants c and n₀ exist with f(n) ≤ c·g(n) for all n ≥ n₀[clf-8].
2. 3n² + 5n + 2 was shown to be O(n²) with c = 10 and n₀ = 1, so constants and lower-order terms are dropped[clf-9].
3. Big-O is only an upper bound; a tight answer needs Θ, and questions asking for a tight bound expect it[clf-11][clf-13].
4. The base of a logarithm does not change the asymptotic class, since bases differ by a constant factor[clf-16].
5. Recurrences and the master theorem are confirmed midterm topics[clf-20].

## Action Items:
- Problem Set 1 is released on Thursday[clf-2].
- Revise L'Hôpital's rule before attempting PS1 question 2[clf-17].
- Use TA office hours (Mon/Wed, 5–6 PM, Lab 3) or #doubts for questions[clf-3].

## Participants:
- Dr. Ananya Krishnan {HOST}
- Rohan Mehta
- Sneha Kulkarni
- Diya Patel, Aarav Sharma and 50 other students`,
    detailed: `### 📌 Key Takeaways
- Asymptotic analysis measures how the number of steps grows with input size n, independent of hardware [clf-1].
- **Definition:** f(n) = O(g(n)) if there are constants c > 0 and n₀ such that f(n) ≤ c·g(n) for all n ≥ n₀ [clf-8].
- **Worked example:** 3n² + 5n + 2 ≤ 10n² for n ≥ 1, so it is O(n²) — and in fact Θ(n²) [clf-9][clf-11].
- Big-O is an upper bound only: 3n² + 5n + 2 is also O(n³), but that bound is loose [clf-11].
- Log bases do not matter asymptotically: log_a n = log_b n / log_b a [clf-16].

### ✅ Action Items
- [ ] Students to attempt Problem Set 1 once it is released on Thursday [clf-2]
- [ ] Students to revise L'Hôpital's rule for PS1 Q2 (ordering growth rates with limits) [clf-17]
- [ ] @Rohan Mehta to run office hours Mon/Wed 5–6 PM in Lab 3 [clf-3]

### 📞 Call Overview
**Course:** CS201 — Data Structures and Algorithms · **Lecture 1** · **Duration:** 15 min
**Participants:** Dr. Ananya Krishnan {HOST}, Rohan Mehta, Sneha Kulkarni and the class

### 🧭 Call Phases
#### Phase 1 — Logistics (00:00–02:20)
Lectures run Tuesday and Thursday at 10:00, with recordings and summaries posted to #lectures [clf-2]. Office hours are Monday and Wednesday, 5–6 PM in Lab 3 [clf-3].

#### Phase 2 — Why growth rate matters (02:20–05:30)
| Algorithm | Worst-case comparisons | n = 1,000,000 |
|---|---|---|
| Linear search | n | 1,000,000 |
| Binary search (sorted) | ⌈log₂ n⌉ | ~20 |

Linear search needs n comparisons in the worst case [clf-5]; binary search halves the range each step [clf-7].

#### Phase 3 — O, Ω and Θ (05:30–09:20)
- **O** — upper bound; **Ω** — lower bound; **Θ** — both, i.e. a tight bound [clf-11].
- Exam guidance: give Θ when the question asks for a tight bound [clf-13].

#### Phase 4 — Growth-rate ladder and loops (09:20–15:00)
1 < log n < √n < n < n log n < n² < n³ < 2ⁿ < n! [clf-14]

\`\`\`python
for i in range(n):          # O(n)
    for j in range(n):      # O(n^2) in total
        ...
i = 1
while i < n:                # O(log n): i doubles every time
    i *= 2
\`\`\`
Loop costs as discussed in class [clf-18].

### 🎯 Consolidated Outcomes
- Recurrences and the master theorem are core midterm material [clf-20].
- Next lecture: merge sort and the first recurrence [clf-18].

### 🔁 Follow-up
- MIT 6.006 Lecture 1 (Algorithms and Computation) is a good companion video; see #resources.`,
  },
  {
    n: 2,
    title: 'Merge sort and solving recurrences',
    daysAgo: 22,
    durationSec: 912,
    tas: ['ta1', 'ta3'],
    labels: ['sorting', 'recurrences'],
    transcript: [
      { at: 0, by: 'prof', text: 'Good morning. Today we write our first divide and conquer algorithm, merge sort, and learn to solve the recurrence that describes its running time.' },
      { at: 44, by: 'prof', text: 'Divide and conquer has three steps. Divide the problem into smaller subproblems, conquer them recursively, and combine the answers. For merge sort we split the array into two halves, sort each half recursively, and merge the two sorted halves.' },
      { at: 104, by: 's9', text: 'How long does the merge step take?' },
      { at: 126, by: 'prof', text: 'Linear time. We keep one pointer into each half, compare the two front elements, and copy the smaller one into the output. Every comparison places one element, so merging n elements costs order n.' },
      { at: 190, by: 'prof', text: 'So the running time satisfies T of n equals two T of n over two plus c n, with T of one a constant. Two subproblems of half the size, plus linear work to merge.' },
      { at: 238, by: 's16', text: 'How do we actually solve that?' },
      { at: 262, by: 'prof', text: 'Draw the recursion tree. The root does c n work. The next level has two nodes of size n over two, so again c n in total. Every level costs c n, and there are log base two of n levels. So the total is c n log n, which is Theta of n log n.' },
      { at: 340, by: 'prof', text: 'The master theorem packages this. For T of n equals a T of n over b plus f of n, compare f of n with n to the power log base b of a. Here a is two and b is two, so n to the log base two of two is n, which matches f of n. That is case two, and the answer is Theta of n log n.' },
      { at: 412, by: 's28', text: 'What if f of n is bigger, like n squared?' },
      { at: 436, by: 'prof', text: 'Then the root dominates. T of n equals two T of n over two plus n squared is Theta of n squared. That is case three, as long as the regularity condition holds, which it does for polynomials.' },
      { at: 500, by: 'ta3', text: 'A useful exam check: write out the work at the first three levels of the tree. If it is equal at every level you are in case two, if it shrinks you are in case three, and if it grows you are in case one.' },
      { at: 566, by: 's2', text: 'Is merge sort in place?' },
      { at: 590, by: 'prof', text: 'The standard version is not. It needs an extra array of size n for merging. It is stable, though: equal keys keep their original order, which matters when you sort records by one field after another.' },
      { at: 660, by: 'prof', text: 'Compare that with insertion sort. Insertion sort is Theta of n squared in the worst case, but on an almost sorted array it runs in nearly linear time, and for tiny arrays it beats merge sort. Real libraries like Python’s Timsort combine both ideas.' },
      { at: 734, by: 's40', text: 'Is there a lower bound for sorting?' },
      { at: 756, by: 'prof', text: 'For comparison sorts, yes. Any comparison-based sort needs Omega of n log n comparisons in the worst case, because the decision tree must have at least n factorial leaves and log of n factorial is Theta of n log n. So merge sort is asymptotically optimal.' },
      { at: 830, by: 'ta1', text: 'Problem Set 1 is now live in the assignments channel. It covers lectures one and two and is due next Friday at midnight.' },
      { at: 868, by: 'prof', text: 'Next week we look at quicksort, which is faster in practice despite a worse worst case. Thank you.' },
    ],
    summary: `## Summary:
The lecture introduced divide and conquer through merge sort and showed how to analyse it with a recurrence. Dr. Krishnan solved T(n) = 2T(n/2) + cn with a recursion tree and the master theorem, compared merge sort with insertion sort, and proved that comparison sorting needs Ω(n log n) comparisons.

## Key outcomes:
1. Merging two sorted halves takes linear time, since every comparison places one element[clf-4].
2. Merge sort satisfies T(n) = 2T(n/2) + cn, which solves to Θ(n log n): log n levels of cn work each[clf-5][clf-7].
3. Master theorem case 2 applies because f(n) = n matches n^(log₂2)[clf-8]; f(n) = n² gives Θ(n²) by case 3[clf-10].
4. Merge sort is stable but not in place, needing an auxiliary array of size n[clf-13].
5. Any comparison sort needs Ω(n log n) comparisons, so merge sort is asymptotically optimal[clf-16].

## Action Items:
- Problem Set 1 (lectures 1–2) is live in #assignments, due next Friday at midnight[clf-17].
- Use the three-level recursion-tree check to pick the master theorem case[clf-11].

## Participants:
- Dr. Ananya Krishnan {HOST}
- Rohan Mehta
- Arjun Nair
- Kavya Nair, Tanvi Deshpande and 49 other students`,
    detailed: `### 📌 Key Takeaways
- **Divide and conquer:** divide, conquer recursively, combine [clf-2].
- Merge is Θ(n): two pointers, one element placed per comparison [clf-4].
- **Recurrence:** T(n) = 2T(n/2) + cn, T(1) = c ⇒ **Θ(n log n)** [clf-5][clf-7].
- Merge sort is **stable** but **not in place** (Θ(n) extra space) [clf-13].
- **Lower bound:** every comparison sort makes Ω(n log n) comparisons in the worst case [clf-16].

### ✅ Action Items
- [ ] Students to submit Problem Set 1 (lectures 1–2) by next Friday, midnight [clf-17]
- [ ] Students to practise identifying master theorem cases with the three-level check [clf-11]

### 📞 Call Overview
**Course:** CS201 · **Lecture 2** · **Duration:** 15 min
**Participants:** Dr. Ananya Krishnan {HOST}, Rohan Mehta, Arjun Nair and the class

### 🧭 Call Phases
#### Phase 1 — Merge sort (00:00–04:00)
\`\`\`python
def merge_sort(a):
    if len(a) <= 1:
        return a
    mid = len(a) // 2
    left, right = merge_sort(a[:mid]), merge_sort(a[mid:])
    return merge(left, right)   # Θ(n)
\`\`\`

#### Phase 2 — Solving the recurrence (04:00–09:30)
| Level | Subproblems | Size | Work |
|---|---|---|---|
| 0 | 1 | n | cn |
| 1 | 2 | n/2 | cn |
| i | 2ⁱ | n/2ⁱ | cn |
| log n | n | 1 | cn |

**Master theorem** for T(n) = aT(n/b) + f(n), compare f(n) with n^(log_b a) [clf-8]:
- Case 1: f smaller ⇒ Θ(n^(log_b a))
- Case 2: equal ⇒ Θ(n^(log_b a) · log n) — merge sort [clf-8]
- Case 3: f larger (with regularity) ⇒ Θ(f(n)) — e.g. 2T(n/2) + n² = Θ(n²) [clf-10]

Exam tip from Arjun: compare the work at the first three levels of the tree [clf-11].

#### Phase 3 — Practicalities and lower bound (09:30–15:00)
- Insertion sort: Θ(n²) worst case, near-linear on almost-sorted input; Timsort combines both [clf-14].
- Decision-tree argument: ≥ n! leaves ⇒ height ≥ log(n!) = Θ(n log n) [clf-16].

### 🎯 Consolidated Outcomes
- Merge sort is asymptotically optimal among comparison sorts [clf-16].
- PS1 is live [clf-17]; next lecture covers quicksort [clf-18].`,
  },
  {
    n: 3,
    title: 'Quicksort, partitioning and randomization',
    daysAgo: 17,
    durationSec: 918,
    tas: ['ta2', 'ta4'],
    labels: ['sorting', 'randomization'],
    transcript: [
      { at: 0, by: 'prof', text: "Today's algorithm is quicksort, invented by Tony Hoare in 1959 and published in The Computer Journal in 1962. The paper is in the resources channel and it's only six pages, so please read it." },
      { at: 52, by: 'prof', text: 'Quicksort is also divide and conquer, but it does the hard work before recursing. Pick a pivot, partition the array so smaller elements go left and larger ones go right, then sort the two sides recursively. No merge step is needed.' },
      { at: 116, by: 's19', text: 'How do we choose the pivot?' },
      { at: 140, by: 'prof', text: 'That is the whole story of quicksort. If we always pick the first element and the input is already sorted, every partition puts zero elements on one side and n minus one on the other. The recurrence becomes T of n equals T of n minus one plus n, which is Theta of n squared.' },
      { at: 210, by: 'prof', text: 'If the pivot splits the array in half every time we get T of n equals two T of n over two plus n, the merge sort recurrence, so Theta of n log n. Even a ninety to ten split every time gives n log n, just with a bigger constant.' },
      { at: 276, by: 's33', text: 'Then how do we guarantee good splits?' },
      { at: 298, by: 'prof', text: 'We cannot guarantee them, but we can make bad ones unlikely. Choose the pivot uniformly at random. Then for every input, the expected running time is Theta of n log n. The randomness is inside the algorithm, not in the input, so no adversary can force the worst case.' },
      { at: 372, by: 'ta4', text: 'The intuition for the exam: a random pivot lands in the middle half of the array with probability one half, and each such good pivot shrinks the problem by at least a quarter. So the expected depth of recursion is logarithmic.' },
      { at: 440, by: 'prof', text: 'Now partitioning. The Lomuto scheme scans once with a boundary index and is easy to code. Hoare’s original scheme moves two pointers inward from both ends and swaps out-of-place pairs. Hoare’s version does about three times fewer swaps on average.' },
      { at: 516, by: 's51', text: 'Is quicksort stable?' },
      { at: 538, by: 'prof', text: 'No. Partitioning swaps elements over long distances, so equal keys can change order. But it sorts in place, using only order log n extra stack space when we recurse into the smaller side first.' },
      { at: 600, by: 's12', text: "If merge sort is always n log n, why is quicksort used more in practice?" },
      { at: 624, by: 'prof', text: 'Smaller constants and better cache behaviour. Partitioning scans memory sequentially and needs no auxiliary array. That is why C’s qsort and many standard libraries use quicksort variants, often introsort, which falls back to heapsort if the recursion gets too deep.' },
      { at: 700, by: 'ta2', text: 'Quick heads up: PS2 on sorting and hashing will be released after lecture four, and it has a coding part where you implement both partition schemes.' },
      { at: 752, by: 'prof', text: 'One more trick: with many duplicate keys, use three-way partitioning into less than, equal to and greater than the pivot. Dijkstra called this the Dutch national flag problem. It makes sorting an array of all-equal keys linear.' },
      { at: 830, by: 's26', text: 'Will we have to prove the expected n log n bound?' },
      { at: 852, by: 'prof', text: 'You should understand the good-pivot argument Fatima described. The full proof with indicator random variables is in the textbook and is optional for the midterm. Next lecture is hashing.' },
    ],
    summary: `## Summary:
The lecture covered quicksort, from Hoare's 1962 paper to modern library implementations. Dr. Krishnan analysed best, worst and randomized cases, compared Lomuto and Hoare partitioning, and explained why quicksort usually beats merge sort in practice despite its quadratic worst case.

## Key outcomes:
1. With a first-element pivot, sorted input gives T(n) = T(n−1) + n = Θ(n²)[clf-4].
2. Balanced or even 90/10 splits give Θ(n log n)[clf-5].
3. A uniformly random pivot gives Θ(n log n) expected time on every input[clf-7], because a random pivot is "good" with probability ½[clf-8].
4. Hoare partitioning does about three times fewer swaps than Lomuto[clf-9]; quicksort is in place but not stable[clf-11].
5. Three-way partitioning (Dutch national flag) handles duplicate keys in linear time[clf-15].
6. The full expected-time proof is optional for the midterm; the good-pivot argument is expected[clf-17].

## Action Items:
- Read Hoare's 1962 Quicksort paper shared in #resources[clf-1].
- PS2 (sorting and hashing) releases after lecture 4 with a partitioning coding task[clf-14].

## Participants:
- Dr. Ananya Krishnan {HOST}
- Sneha Kulkarni
- Fatima Sheikh
- Harsh Vardhan, Shreya Sinha and 48 other students`,
    detailed: `### 📌 Key Takeaways
- Quicksort (Hoare, 1959; published 1962) partitions around a pivot, then recurses — no merge step [clf-1][clf-2].
- **Worst case** Θ(n²): first-element pivot on sorted input ⇒ T(n) = T(n−1) + n [clf-4].
- **Randomized pivot** ⇒ expected Θ(n log n) for every input [clf-7].
- In place (O(log n) stack if you recurse into the smaller side), **not stable** [clf-11].
- Faster than merge sort in practice: sequential scans, no extra array; libraries use introsort [clf-13].

### ✅ Action Items
- [ ] Students to read C. A. R. Hoare, *Quicksort*, The Computer Journal 5(1), 1962 [clf-1]
- [ ] @Sneha Kulkarni to release PS2 (sorting + hashing, implement both partition schemes) after lecture 4 [clf-14]

### 📞 Call Overview
**Course:** CS201 · **Lecture 3** · **Duration:** 15 min
**Participants:** Dr. Ananya Krishnan {HOST}, Sneha Kulkarni, Fatima Sheikh and the class

### 🧭 Call Phases
#### Phase 1 — The algorithm and its cases (00:00–06:10)
| Split | Recurrence | Time |
|---|---|---|
| 0 / n−1 (sorted input, first pivot) | T(n−1) + n | Θ(n²) [clf-4] |
| n/2 / n/2 | 2T(n/2) + n | Θ(n log n) [clf-5] |
| 9n/10 / n/10 | T(9n/10) + T(n/10) + n | Θ(n log n) [clf-5] |

#### Phase 2 — Randomization (06:10–07:20)
Random pivot ⇒ no adversarial input [clf-7]. A pivot in the middle half (probability ½) shrinks the problem by ≥ ¼, so expected recursion depth is O(log n) [clf-8].

#### Phase 3 — Partition schemes (07:20–15:00)
\`\`\`python
def lomuto(a, lo, hi):
    pivot, i = a[hi], lo
    for j in range(lo, hi):
        if a[j] < pivot:
            a[i], a[j] = a[j], a[i]; i += 1
    a[i], a[hi] = a[hi], a[i]
    return i
\`\`\`
- Hoare's two-pointer scheme: ~3× fewer swaps [clf-9].
- Three-way partition (Dijkstra's Dutch national flag) for duplicates [clf-15].

### 🎯 Consolidated Outcomes
- Midterm expects the good-pivot intuition, not the indicator-variable proof [clf-17].

### 🔁 Follow-up
- Hoare (1962) — DOI 10.1093/comjnl/5.1.10, linked in #resources.`,
  },
  {
    n: 4,
    title: 'Hashing and hash tables',
    daysAgo: 15,
    durationSec: 909,
    tas: ['ta1', 'ta5'],
    labels: ['hashing', 'dictionaries'],
    transcript: [
      { at: 0, by: 'prof', text: 'Today: the data structure you use most without thinking about it, the hash table. Python dictionaries, Java HashMaps and database indexes are all built on it.' },
      { at: 46, by: 'prof', text: 'The goal is a dictionary: insert, delete and search by key in constant time on average. Idea: compute an index from the key with a hash function h that maps keys into m slots, and store the item in slot h of k.' },
      { at: 108, by: 's6', text: 'What if two keys land in the same slot?' },
      { at: 130, by: 'prof', text: 'That is a collision, and by the pigeonhole principle they are unavoidable once there are more possible keys than slots. Two classic fixes. Chaining keeps a linked list in each slot. Open addressing stores everything in the table itself and probes for the next free slot.' },
      { at: 196, by: 'prof', text: 'Define the load factor alpha as n over m, the number of items divided by the number of slots. With chaining and a good hash function, the expected length of a chain is alpha, so search costs order one plus alpha.' },
      { at: 252, by: 's37', text: 'So we want alpha small?' },
      { at: 274, by: 'prof', text: 'We want alpha bounded by a constant. When alpha gets too large we double the table and rehash everything. Rehashing is order n, but it happens rarely, so the amortized cost of an insert is still constant. Same argument as dynamic arrays.' },
      { at: 340, by: 'ta5', text: 'This amortized doubling argument is exactly PS2 question three, so pay attention to the accounting.' },
      { at: 382, by: 'prof', text: 'What makes a hash function good? It should spread keys uniformly and be fast to compute. The division method, k mod m, works well when m is a prime not close to a power of two. A bad choice like m equals one thousand and keys that are phone numbers clusters badly.' },
      { at: 450, by: 's14', text: 'Can someone attack a hash table by choosing bad keys?' },
      { at: 472, by: 'prof', text: 'Yes. If the hash function is fixed and public, an adversary can send keys that all collide, and every operation becomes linear. The defence is universal hashing: pick the hash function at random from a family when the table is created. Then for any two distinct keys, the probability they collide is at most one over m.' },
      { at: 550, by: 'prof', text: 'Open addressing with linear probing checks h of k, then h of k plus one, and so on. It is very cache friendly, but long runs of occupied slots form, called primary clustering, so we keep alpha below about point seven.' },
      { at: 616, by: 's48', text: 'How do we delete in open addressing?' },
      { at: 640, by: 'prof', text: 'You cannot just empty the slot, because that would break the probe sequence for later keys. We mark it with a tombstone, a deleted marker that search skips over and insert can reuse.' },
      { at: 702, by: 'ta1', text: 'PS2 is out tonight. It covers sorting and hashing, and is due a week from Friday.' },
      { at: 742, by: 'prof', text: 'One limitation to remember: hash tables do not keep keys in order. If you need the minimum, the successor of a key, or a range query, a hash table cannot help. That is why next lecture is about balanced search trees.' },
      { at: 816, by: 's21', text: 'Is the constant-time bound worst case or average?' },
      { at: 838, by: 'prof', text: 'Expected, under the assumption of a good or random hash function. Worst case is still linear. Keep that distinction clear in your answers.' },
    ],
    summary: `## Summary:
The lecture introduced hash tables as the practical way to get expected constant-time dictionary operations. Dr. Krishnan covered collisions, chaining versus open addressing, the load factor and table doubling, what makes a good hash function, universal hashing as a defence against adversarial keys, and deletion with tombstones.

## Key outcomes:
1. Collisions are unavoidable; chaining and open addressing are the two standard fixes[clf-4].
2. With chaining, search costs O(1 + α) expected, where α = n/m is the load factor[clf-5].
3. Doubling the table when α grows keeps inserts O(1) amortized despite O(n) rehashing[clf-7].
4. Universal hashing makes the collision probability of any two keys at most 1/m, defeating adversarial inputs[clf-11].
5. Open-addressing deletes use tombstones so probe sequences stay intact[clf-14].
6. The O(1) bound is expected, not worst case, and hash tables cannot answer order queries[clf-16][clf-18].

## Action Items:
- PS2 (sorting and hashing) is released tonight, due a week from Friday[clf-15].
- Review the amortized doubling argument for PS2 question 3[clf-8].

## Participants:
- Dr. Ananya Krishnan {HOST}
- Rohan Mehta
- Vikram Iyer
- Vihaan Gupta, Zoya Siddiqui and 49 other students`,
    detailed: `### 📌 Key Takeaways
- Hash tables give **expected O(1)** insert / delete / search [clf-2][clf-18].
- Collisions are unavoidable (pigeonhole); handle them by **chaining** or **open addressing** [clf-4].
- **Load factor** α = n/m; chaining search is O(1 + α) expected [clf-5].
- **Table doubling** keeps α bounded with O(1) amortized inserts [clf-7].
- **Universal hashing**: Pr[h(x) = h(y)] ≤ 1/m for x ≠ y [clf-11].

### ✅ Action Items
- [ ] @Rohan Mehta to release PS2 tonight; due a week from Friday [clf-15]
- [ ] Students to study the amortized analysis of doubling (PS2 Q3) [clf-8]

### 📞 Call Overview
**Course:** CS201 · **Lecture 4** · **Duration:** 15 min
**Participants:** Dr. Ananya Krishnan {HOST}, Rohan Mehta, Vikram Iyer and the class

### 🧭 Call Phases
#### Phase 1 — Dictionaries and collisions (00:00–04:10)
| Strategy | Where colliding keys go | Notes |
|---|---|---|
| Chaining | linked list per slot | simple, α can exceed 1 |
| Linear probing | next free slot | cache-friendly, primary clustering, keep α < 0.7 [clf-12] |

#### Phase 2 — Load factor and resizing (04:10–06:20)
Double m and rehash when α passes a threshold; total cost of n inserts is O(n) ⇒ O(1) amortized [clf-7].

#### Phase 3 — Hash functions and attacks (06:20–10:20)
- Division method h(k) = k mod m with m prime, away from powers of two [clf-9].
- A fixed public hash function can be attacked with colliding keys [clf-11].
- Universal family (Carter–Wegman): h_{a,b}(k) = ((a·k + b) mod p) mod m.

#### Phase 4 — Deletion and limits (10:20–15:00)
- Tombstones for open-addressing deletes [clf-14].
- No ordering: min, successor and range queries need search trees [clf-16].

### 🎯 Consolidated Outcomes
- Always state that O(1) is an expected bound, worst case Θ(n) [clf-18].
- Next lecture: balanced binary search trees [clf-16].`,
  },
  {
    n: 5,
    title: 'Binary search trees and balanced trees',
    daysAgo: 10,
    durationSec: 915,
    tas: ['ta3', 'ta4'],
    labels: ['trees', 'balancing'],
    transcript: [
      { at: 0, by: 'prof', text: 'Last time we saw that hash tables cannot answer order queries. Today we fix that with binary search trees, and then make them balanced so the guarantees hold in the worst case.' },
      { at: 50, by: 'prof', text: 'A binary search tree stores keys so that everything in a node’s left subtree is smaller and everything in its right subtree is larger. Search, insert, minimum, maximum, successor and predecessor all walk a single root-to-leaf path, so they cost order h, the height of the tree.' },
      { at: 118, by: 's3', text: 'What is the height in the worst case?' },
      { at: 140, by: 'prof', text: 'If you insert keys in sorted order, the tree degenerates into a linked list and h is n. So a plain BST can be linear time per operation. We need to keep h at order log n.' },
      { at: 196, by: 'prof', text: 'AVL trees, from Adelson-Velsky and Landis in 1962, keep a balance invariant: at every node, the heights of the left and right subtrees differ by at most one. That forces the height to be at most about one point four four log n.' },
      { at: 262, by: 's44', text: 'How do we fix the balance after an insert?' },
      { at: 284, by: 'prof', text: 'With rotations. A rotation rearranges three nodes in constant time while preserving the search-tree order. The left-left and right-right cases need one rotation, the left-right and right-left cases need a double rotation. After an insert, at most one place needs fixing.' },
      { at: 360, by: 'ta3', text: 'In the midterm you will be asked to draw the tree after a sequence of inserts. Always recompute the heights bottom-up and fix the lowest unbalanced node first.' },
      { at: 420, by: 'prof', text: 'When data lives on disk, reading a node costs a disk access, so we want very wide, shallow trees. B-trees, introduced by Bayer and McCreight in 1972, store hundreds of keys per node. With a branching factor of five hundred, a billion keys fit in a tree of height four. Every database index you use is a B-tree or B-plus tree.' },
      { at: 500, by: 's29', text: 'Is there a simpler way to get log n without rotations?' },
      { at: 522, by: 'prof', text: 'Yes, skip lists, from William Pugh in 1990. Keep a sorted linked list, then promote each element to a higher express lane with probability one half. Search drops down level by level and takes expected order log n. Redis uses skip lists for its sorted sets.' },
      { at: 596, by: 'ta4', text: 'Both papers, Bayer and McCreight and the Pugh skip list paper, are in the resources channel. The skip list paper is very readable.' },
      { at: 650, by: 's57', text: 'So which balanced tree should we use in our own code?' },
      { at: 672, by: 'prof', text: 'Use your language’s library. Java’s TreeMap and C++ std map are red-black trees, a cousin of AVL with fewer rotations on update. What matters for this course is that you can explain the invariant, the height bound and the rotations.' },
      { at: 744, by: 'prof', text: 'Midterm announcement: the midterm is next Tuesday in the main hall. It covers lectures one to five, plus BFS and DFS from lecture six. Dijkstra will not be on the midterm.' },
      { at: 806, by: 's38', text: 'Is the midterm open book?' },
      { at: 828, by: 'prof', text: 'Closed book, but you may bring one A4 sheet of handwritten notes, both sides. Rohan will post the details in announcements.' },
    ],
    summary: `## Summary:
The lecture introduced binary search trees for order queries and showed why they need balancing. Dr. Krishnan covered AVL trees and rotations, B-trees for disk-based data, and skip lists as a randomized alternative, and announced the midterm date and syllabus.

## Key outcomes:
1. BST operations cost O(h); sorted insertion makes h = n, so balancing is required[clf-2][clf-4].
2. AVL trees keep subtree heights within one of each other, bounding height by ~1.44 log n[clf-5].
3. Rotations restore balance in O(1); after an insert at most one place needs a single or double rotation[clf-7].
4. B-trees (Bayer–McCreight, 1972) use wide nodes to minimise disk reads; a billion keys fit in height four[clf-9].
5. Skip lists (Pugh, 1990) give expected O(log n) search with random promotion; Redis uses them[clf-11].
6. The midterm is next Tuesday, closed book with one A4 handwritten sheet, covering lectures 1–5 plus BFS/DFS; Dijkstra is excluded[clf-15][clf-17].

## Action Items:
- Rohan Mehta to post the midterm details in #announcements[clf-17].
- Practise drawing AVL trees after a sequence of inserts[clf-8].
- Read the B-tree and skip list papers in #resources[clf-12].

## Participants:
- Dr. Ananya Krishnan {HOST}
- Arjun Nair
- Fatima Sheikh
- Ishita Reddy, Nisha Verma and 48 other students`,
    detailed: `### 📌 Key Takeaways
- BST property: left < node < right; all operations are **O(h)** [clf-2].
- Sorted inserts make a plain BST a linked list (h = n) [clf-4].
- **AVL invariant**: |height(left) − height(right)| ≤ 1 at every node ⇒ h ≤ ~1.44 log₂ n [clf-5].
- **B-trees** for disks: branching factor ~500 ⇒ 10⁹ keys at height 4 [clf-9].
- **Skip lists**: probabilistic levels, expected O(log n) [clf-11].

### ✅ Action Items
- [ ] @Rohan Mehta to post midterm logistics in #announcements [clf-17]
- [ ] Students to practise AVL insert sequences, fixing the lowest unbalanced node first [clf-8]
- [ ] Students to read Bayer & McCreight (1972) and Pugh (1990) [clf-12]

### 📞 Call Overview
**Course:** CS201 · **Lecture 5** · **Duration:** 15 min
**Participants:** Dr. Ananya Krishnan {HOST}, Arjun Nair, Fatima Sheikh and the class

### 🧭 Call Phases
#### Phase 1 — Binary search trees (00:00–03:15)
Search, insert, min/max, successor and predecessor follow one root-to-leaf path [clf-2].

#### Phase 2 — AVL trees (03:15–07:00)
| Imbalance | Fix |
|---|---|
| Left-Left / Right-Right | single rotation |
| Left-Right / Right-Left | double rotation |
At most one fix per insert [clf-7].

#### Phase 3 — Beyond binary trees (07:00–12:20)
- **B-trees**: wide nodes, few disk reads, the basis of database indexes [clf-9].
- **Skip lists**: express lanes with promotion probability ½ [clf-11].
- In practice, use library maps (often red-black trees) [clf-14].

#### Phase 4 — Midterm announcement (12:20–15:00)
Next Tuesday, main hall; lectures 1–5 + BFS/DFS; **no Dijkstra** [clf-15]. Closed book, one handwritten A4 sheet [clf-17].

### 🎯 Consolidated Outcomes
- [clf-15] defines the midterm syllabus; [clf-17] the allowed material.`,
  },
  {
    n: 6,
    title: 'Graphs: BFS, DFS and Dijkstra’s algorithm',
    daysAgo: 8,
    durationSec: 921,
    tas: ['ta4', 'ta5'],
    labels: ['graphs', 'shortestpaths'],
    transcript: [
      { at: 0, by: 'prof', text: 'Today we move to graphs. Road networks, social networks, the web and course prerequisites are all graphs: a set of vertices V and edges E.' },
      { at: 44, by: 'prof', text: 'Representation first. An adjacency matrix uses V squared space and answers is there an edge in constant time. An adjacency list uses V plus E space and lets you iterate over a vertex’s neighbours efficiently. Most real graphs are sparse, so we use adjacency lists.' },
      { at: 110, by: 'prof', text: 'Breadth-first search explores the graph in layers using a queue. Start at s, visit all neighbours, then their neighbours, and so on. Every vertex and edge is processed once, so BFS runs in order V plus E. In an unweighted graph, BFS gives shortest paths in number of edges.' },
      { at: 184, by: 's11', text: 'Why does BFS give shortest paths?' },
      { at: 206, by: 'prof', text: 'Because it discovers vertices in order of distance. Every vertex at distance k is dequeued before any vertex at distance k plus one, so the first time we reach a vertex is along a shortest path.' },
      { at: 262, by: 'prof', text: 'Depth-first search instead goes as deep as possible with a stack or recursion, then backtracks. Also order V plus E. Tarjan’s 1972 paper showed DFS solves many problems in linear time: cycle detection, topological sort, and strongly connected components.' },
      { at: 340, by: 'ta4', text: 'For topological sort, run DFS and output vertices in reverse order of finishing time. It only works on directed acyclic graphs, which is a typical midterm trap.' },
      { at: 396, by: 's53', text: 'What if the edges have weights?' },
      { at: 418, by: 'prof', text: 'Then BFS is no longer enough. Dijkstra’s algorithm, from his 1959 paper, handles non-negative weights. Keep a priority queue of tentative distances, repeatedly extract the closest unvisited vertex, and relax its outgoing edges: if going through u gives a shorter path to v, update v.' },
      { at: 492, by: 'prof', text: 'With a binary heap, each extract-min and decrease-key costs log V, so Dijkstra runs in order of V plus E times log V. With a Fibonacci heap it improves to E plus V log V, but binary heaps are faster in practice.' },
      { at: 560, by: 's17', text: 'Why does it fail with negative edges?' },
      { at: 582, by: 'prof', text: 'Dijkstra finalises a vertex when it is extracted and never revisits it. A negative edge discovered later could make an already finalised distance shorter, so the answer can be wrong. For negative weights we use Bellman-Ford, which is order V times E and also detects negative cycles.' },
      { at: 660, by: 'ta5', text: 'Reminder that Dijkstra and Bellman-Ford are not on the midterm, only BFS and DFS from today. They will be on the final.' },
      { at: 712, by: 'prof', text: 'A quick example to fix ideas. Vertices A, B, C, D. Edges A to B weight four, A to C weight one, C to B weight two, B to D weight one. Dijkstra from A finalises A at zero, C at one, then B at three through C, not four, and finally D at four.' },
      { at: 790, by: 's24', text: 'So the direct edge A to B is never used?' },
      { at: 812, by: 'prof', text: 'Correct, the path through C is shorter. Good luck on the midterm next Tuesday. Use the one-nighter energy wisely and sleep before the exam.' },
    ],
    summary: `## Summary:
The lecture introduced graphs and the core traversal algorithms. Dr. Krishnan compared adjacency matrices and lists, covered BFS and DFS with their applications, and presented Dijkstra's algorithm for non-negative weighted shortest paths, including why it fails with negative edges.

## Key outcomes:
1. Adjacency lists (Θ(V + E) space) are preferred for sparse graphs[clf-2].
2. BFS runs in O(V + E) and gives shortest paths in unweighted graphs, since it discovers vertices in order of distance[clf-3][clf-5].
3. DFS also runs in O(V + E) and underpins cycle detection, topological sort and SCCs (Tarjan, 1972)[clf-6].
4. Topological sort is DFS in reverse finishing order and applies only to DAGs[clf-7].
5. Dijkstra with a binary heap runs in O((V + E) log V) and requires non-negative weights; Bellman-Ford handles negative edges in O(VE)[clf-10][clf-12].
6. Worked example: shortest A→B is 3 via C, not the direct edge of weight 4[clf-14].

## Action Items:
- Midterm covers BFS and DFS from this lecture; Dijkstra and Bellman-Ford move to the final[clf-13].
- Rest well before the midterm next Tuesday[clf-16].

## Participants:
- Dr. Ananya Krishnan {HOST}
- Fatima Sheikh
- Vikram Iyer
- Krishna Iyer, Tara Fernandes and 49 other students`,
    detailed: `### 📌 Key Takeaways
- Graph G = (V, E); use **adjacency lists** for sparse graphs [clf-2].
- **BFS**: queue, layer by layer, O(V + E), shortest paths in unweighted graphs [clf-3][clf-5].
- **DFS**: stack/recursion, O(V + E); cycle detection, topological sort, SCCs (Tarjan 1972) [clf-6].
- **Dijkstra** (1959): priority queue + relaxation, non-negative weights only [clf-9][clf-12].

### ✅ Action Items
- [ ] Students to revise BFS/DFS for the midterm; Dijkstra/Bellman-Ford are for the final [clf-13]
- [ ] Students to practise topological sort on DAGs (reverse finishing order) [clf-7]

### 📞 Call Overview
**Course:** CS201 · **Lecture 6** · **Duration:** 15 min
**Participants:** Dr. Ananya Krishnan {HOST}, Fatima Sheikh, Vikram Iyer and the class

### 🧭 Call Phases
#### Phase 1 — Representations (00:00–01:50)
| | Space | Edge check | Iterate neighbours |
|---|---|---|---|
| Matrix | Θ(V²) | O(1) | Θ(V) |
| List | Θ(V + E) | O(deg) | O(deg) |

#### Phase 2 — Traversals (01:50–06:35)
\`\`\`python
from collections import deque
def bfs(adj, s):
    dist = {s: 0}; q = deque([s])
    while q:
        u = q.popleft()
        for v in adj[u]:
            if v not in dist:
                dist[v] = dist[u] + 1; q.append(v)
    return dist
\`\`\`

#### Phase 3 — Dijkstra (06:35–15:00)
- Extract-min, relax edges; O((V + E) log V) with a binary heap [clf-10].
- Fails with negative edges because vertices are finalised early; use Bellman-Ford O(VE) [clf-12].
- Example: A→C (1), C→B (2), B→D (1) ⇒ dist(B) = 3, dist(D) = 4 [clf-14].

### 🎯 Consolidated Outcomes
- Midterm next Tuesday covers BFS/DFS only from this lecture [clf-13][clf-16].`,
  },
];
