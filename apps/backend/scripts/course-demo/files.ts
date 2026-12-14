/**
 * Files in the CS201 demo: what the staff upload (PDFs) and what Notes Maker delivers
 * (Markdown and HTML). Every file keeps its plain text too, which is what the agents'
 * `spaces-fetch-attachment` calls return.
 */

export type DemoFile = {
  key: string;
  name: string;
  mime: string;
  /** The text an extractor would read from it. */
  text: string;
  bytes: () => Buffer;
};

/**
 * A minimal, valid single-font PDF: one or more pages of left-aligned text. Enough for viewers
 * and text extraction; no layout engine needed.
 */
export function textPdf(title: string, body: string): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const wrap = (line: string, width = 92): string[] => {
    if (line.length <= width) return [line];
    const out: string[] = [];
    let rest = line;
    while (rest.length > width) {
      const cut = rest.lastIndexOf(' ', width);
      const at = cut > 20 ? cut : width;
      out.push(rest.slice(0, at));
      rest = rest.slice(at).trimStart();
    }
    if (rest) out.push(rest);
    return out;
  };
  // PDF base fonts speak WinAnsi, not UTF-8: fold the few non-ASCII glyphs used in the content.
  const ascii = (s: string) =>
    s
      .replace(/[–—]/g, '-')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/Θ/g, 'Theta')
      .replace(/Ω/g, 'Omega')
      .replace(/α/g, 'alpha')
      .replace(/≤/g, '<=')
      .replace(/≥/g, '>=')
      .replace(/·/g, '*')
      .replace(/²/g, '^2')
      .replace(/³/g, '^3')
      .replace(/₀/g, '0')
      .replace(/₂/g, '2')
      .replace(/…/g, '...')
      .replace(/[^\x20-\x7E]/g, '');

  const lines = [title, '', ...body.split('\n')].flatMap((l) => wrap(ascii(l)));
  const perPage = 52;
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));

  const objects: string[] = [];
  const add = (s: string) => objects.push(s) - 1 + 1; // 1-based object number
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const bold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const pageIds: number[] = [];
  pages.forEach((page, p) => {
    const ops = page
      .map((l, i) => {
        const isTitle = p === 0 && i === 0;
        const y = 800 - i * 14.5;
        return `BT /${isTitle ? 'F2 15' : 'F1 10'} Tf 48 ${y.toFixed(1)} Td (${esc(l)}) Tj ET`;
      })
      .join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Contents ${content} 0 R ` +
          `/Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> >> >>`,
      ),
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const pdf = (key: string, name: string, title: string, text: string): DemoFile => ({
  key,
  name,
  mime: 'application/pdf',
  text: `${title}\n\n${text}`,
  bytes: () => textPdf(title, text),
});

const doc = (key: string, name: string, mime: string, text: string): DemoFile => ({
  key,
  name,
  mime,
  text,
  bytes: () => Buffer.from(text, 'utf-8'),
});

const htmlPage = (title: string, body: string) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { --ink:#1f2937; --muted:#6b7280; --line:#e5e7eb; --accent:#4f46e5; --soft:#eef2ff; }
  body { font: 15px/1.55 -apple-system, "Segoe UI", Inter, sans-serif; color: var(--ink); max-width: 980px; margin: 32px auto; padding: 0 20px; }
  h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 28px 0 8px; color: var(--accent); }
  .sub { color: var(--muted); margin-bottom: 20px; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; }
  th, td { border: 1px solid var(--line); padding: 7px 10px; text-align: left; vertical-align: top; }
  th { background: var(--soft); }
  code, pre { font-family: "JetBrains Mono", Menlo, monospace; font-size: 13px; }
  pre { background: #f8fafc; border: 1px solid var(--line); padding: 10px 12px; border-radius: 6px; overflow-x: auto; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 12px; }
  .card { border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; }
  .card h3 { margin: 0 0 6px; font-size: 15px; }
  details { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin: 8px 0; }
  summary { cursor: pointer; font-weight: 600; }
  .tag { display: inline-block; background: var(--soft); color: var(--accent); border-radius: 999px; padding: 1px 8px; font-size: 12px; margin-left: 6px; }
  footer { color: var(--muted); font-size: 12px; margin-top: 28px; border-top: 1px solid var(--line); padding-top: 10px; }
</style>
</head>
<body>
${body}
</body>
</html>
`;

export const FILES: Record<string, DemoFile> = {
  syllabus: pdf(
    'syllabus',
    'CS201_Syllabus_Monsoon.pdf',
    'CS201 - Data Structures and Algorithms: Course Syllabus',
    `Instructor: Dr. Ananya Krishnan. Head TA: Rohan Mehta. TAs: Sneha Kulkarni, Arjun Nair, Fatima Sheikh, Vikram Iyer.
Lectures: Tuesday and Thursday, 10:00-10:15 (online, recorded in #lectures). Office hours: Mon/Wed 17:00-18:00, Lab 3.

Course objectives
Reason about correctness and efficiency of algorithms; choose the right data structure for a problem; analyse running time with asymptotic notation and recurrences.

Schedule
Week 1: Asymptotic analysis, Big-O / Omega / Theta. Merge sort, recurrences, master theorem.
Week 2: Quicksort and randomization (read Hoare 1962). Hashing and hash tables.
Week 3: Binary search trees, AVL trees, B-trees (Bayer and McCreight 1972), skip lists (Pugh 1990). Graphs, BFS, DFS (Tarjan 1972), Dijkstra (1959).
Week 4: Midterm. Weeks 5-8: heaps, dynamic programming, minimum spanning trees, NP-completeness.

Grading
Problem sets 30% (PS1-PS4), midterm 30%, final 40%. Late policy: 2 free late days across the semester.

Textbooks (free)
Jeff Erickson, Algorithms (CC BY 4.0) - jeffe.cs.illinois.edu/teaching/algorithms
Pat Morin, Open Data Structures - opendatastructures.org
Sedgewick and Wayne, Algorithms 4th ed. booksite - algs4.cs.princeton.edu

Academic integrity
Discuss ideas freely; write your own solutions and code. The course agents (Xyne, Teaching Assistant, Notes Maker) may explain concepts but will not hand out problem-set solutions.`,
  ),
  ps1: pdf(
    'ps1',
    'CS201_PS1_Asymptotics_Recurrences.pdf',
    'CS201 Problem Set 1 - Asymptotics and Recurrences',
    `Due: Friday, 23:59. Covers lectures 1 and 2. Submit a single PDF.

Q1 (4 marks). Prove from the definition that 5n^3 + 2n log n + 7 = O(n^3). State your c and n0.
Q2 (6 marks). Order these functions by growth rate and justify each step with a limit: n log n, n^1.01, (log n)^5, 2^sqrt(log n), n / log n.
Q3 (4 marks). Give the running time of: for (i = 1; i < n; i = i * 3) for (j = 0; j < i; j++) work(). Justify.
Q4 (4 marks). Solve T(n) = 3T(n/4) + n log n using the master theorem. Name the case and verify any condition it requires.
Q5 (6 marks). Draw the recursion tree for T(n) = T(n/3) + T(2n/3) + n and show T(n) = Theta(n log n).
Bonus (2 marks). Why does merge sort's comparison count match the Omega(n log n) lower bound for comparison sorting?`,
  ),
  ps2: pdf(
    'ps2',
    'CS201_PS2_Sorting_Hashing.pdf',
    'CS201 Problem Set 2 - Sorting and Hashing',
    `Due: a week from Friday, 23:59. Covers lectures 3 and 4.

Q1 (5 marks). Show that quicksort with a first-element pivot takes Theta(n^2) on sorted input. Write the recurrence.
Q2 (5 marks). Explain why a uniformly random pivot gives expected O(n log n) for every input (good-pivot argument is enough).
Q3 (5 marks). Table doubling: prove that n inserts into a hash table that doubles when alpha > 1 cost O(n) in total.
Q4 (5 marks). Linear probing: insert 22, 41, 53, 46, 30, 13, 1, 67 into a table of size 11 with h(k) = k mod 11. Show the final table, then delete 41 and search for 30.
Coding (10 marks). Implement lomuto_partition and hoare_partition in Python. Each returns an index p used by the recursion. Report swap counts on 10 random arrays of size 10,000.`,
  ),
  midtermPractice: pdf(
    'midtermPractice',
    'CS201_Midterm_Practice_Paper.pdf',
    'CS201 Midterm - Practice Paper',
    `Closed book. One handwritten A4 sheet (both sides) allowed. 90 minutes. Syllabus: lectures 1-5 plus BFS and DFS.

1. True or false, with a one-line reason: (a) n^2 = O(n^3) (b) n^2 = Theta(n^3) (c) log_2 n = Theta(log_10 n).
2. Solve T(n) = 4T(n/2) + n^2 and T(n) = 2T(n/2) + 1.
3. Quicksort: give an input of size 8 that makes first-element-pivot quicksort do the maximum number of comparisons.
4. Hashing: explain why deleting in open addressing needs tombstones.
5. Insert 50, 40, 30, 45, 47 into an empty AVL tree. Draw the tree after each rotation.
6. Run BFS from vertex A on the given graph and list vertices in order of discovery with their distances.
7. Give a graph with a cycle and explain how DFS detects it.`,
  ),

  notesL1: doc(
    'notesL1',
    'CS201_L1_Asymptotics_Notes.md',
    'text/markdown',
    `# CS201 · Lecture 1 — Asymptotic analysis (revision notes)

## 1. Why asymptotics
Count how the number of steps grows with input size *n*, independent of the machine.
Linear search: *n* comparisons in the worst case. Binary search: ⌈log₂ n⌉ (≈ 20 for n = 10⁶).

## 2. Definitions
| Notation | Meaning | Formal |
|---|---|---|
| f = O(g) | upper bound | ∃ c, n₀ : f(n) ≤ c·g(n) ∀ n ≥ n₀ |
| f = Ω(g) | lower bound | ∃ c, n₀ : f(n) ≥ c·g(n) ∀ n ≥ n₀ |
| f = Θ(g) | tight bound | f = O(g) and f = Ω(g) |

**Worked example.** 3n² + 5n + 2 ≤ 10n² for n ≥ 1 ⇒ O(n²); it is also Θ(n²).
It is *also* O(n³) — true but loose. It is **not** O(n): dividing by n gives 3n + 5 + 2/n ≤ c, impossible for a constant c.

## 3. Growth-rate ladder
1 < log n < √n < n < n log n < n² < n³ < 2ⁿ < n!
Log base does not matter: log_a n = log_b n / log_b a.

## 4. Loop patterns
- \`for i in range(n)\` → Θ(n)
- two nested loops to n → Θ(n²)
- \`i *= 2\` until n → Θ(log n)
- outer \`i *= 2\`, inner to i → Θ(n) (geometric series 1 + 2 + 4 + … + n)

## 5. Exam tips
- Asked for a tight bound? Answer with Θ.
- Show c and n₀ explicitly in proofs.

## 6. Practice
1. Show 7n log n + 3n = Θ(n log n).
2. Is 2ⁿ⁺¹ = O(2ⁿ)? Is 2²ⁿ = O(2ⁿ)?
3. Running time of: \`i = n; while i > 1: i = i // 3\`?

<details><summary>Answers</summary>

1. Upper: ≤ 10 n log n for n ≥ 2; lower: ≥ 7 n log n. 2. Yes (c = 2); no (ratio 2ⁿ → ∞). 3. Θ(log n).
</details>

_Source: Lecture 1 detailed summary and transcript (#lectures)._
`,
  ),
  sortingHtml: doc(
    'sortingHtml',
    'CS201_Sorting_Comparison.html',
    'text/html',
    htmlPage(
      'CS201 · Sorting algorithms compared',
      `<h1>Sorting algorithms compared</h1>
<div class="sub">CS201 · Lectures 2 and 3 · generated by Notes Maker</div>
<table>
<tr><th>Algorithm</th><th>Best</th><th>Average</th><th>Worst</th><th>Extra space</th><th>Stable</th><th>When to use</th></tr>
<tr><td>Insertion sort</td><td>Θ(n)</td><td>Θ(n²)</td><td>Θ(n²)</td><td>O(1)</td><td>Yes</td><td>tiny or nearly sorted arrays; inside Timsort</td></tr>
<tr><td>Merge sort</td><td>Θ(n log n)</td><td>Θ(n log n)</td><td>Θ(n log n)</td><td>Θ(n)</td><td>Yes</td><td>guaranteed n log n, linked lists, external sorting</td></tr>
<tr><td>Quicksort (random pivot)</td><td>Θ(n log n)</td><td>Θ(n log n) expected</td><td>Θ(n²)</td><td>O(log n) stack</td><td>No</td><td>fastest in practice on arrays (cache-friendly)</td></tr>
</table>
<h2>Recurrences</h2>
<div class="grid">
<div class="card"><h3>Merge sort</h3><code>T(n) = 2T(n/2) + Θ(n)</code> → master theorem case 2 → Θ(n log n)</div>
<div class="card"><h3>Quicksort, worst</h3><code>T(n) = T(n−1) + Θ(n)</code> → Θ(n²) (sorted input, first-element pivot)</div>
<div class="card"><h3>Quicksort, 90/10 split</h3><code>T(n) = T(9n/10) + T(n/10) + Θ(n)</code> → Θ(n log n)</div>
</div>
<h2>Lower bound</h2>
<p>Any comparison sort needs Ω(n log n) comparisons: a decision tree with n! leaves has height ≥ log₂(n!) = Θ(n log n). Merge sort is optimal.</p>
<h2>Partition schemes</h2>
<table>
<tr><th>Scheme</th><th>Idea</th><th>Swaps</th></tr>
<tr><td>Lomuto</td><td>single scan, boundary index, pivot = last</td><td>more</td></tr>
<tr><td>Hoare (1962)</td><td>two pointers moving inward, swap out-of-place pairs</td><td>~3× fewer</td></tr>
<tr><td>Three-way (Dutch national flag)</td><td>&lt; pivot | = pivot | &gt; pivot</td><td>linear on all-equal keys</td></tr>
</table>
<footer>Sources: Lecture 2 and Lecture 3 detailed summaries in #lectures.</footer>`,
    ),
  ),
  treeFlashcards: doc(
    'treeFlashcards',
    'CS201_Trees_Flashcards.md',
    'text/markdown',
    `# CS201 · Trees flashcards (Lecture 5)

**Q1. What does every BST operation cost?**
A. O(h), the height: search, insert, min/max, successor and predecessor each follow one root-to-leaf path.

**Q2. When does a plain BST have h = n?**
A. When keys are inserted in sorted order; it degenerates into a linked list.

**Q3. State the AVL invariant.**
A. At every node the heights of the left and right subtrees differ by at most 1.

**Q4. AVL height bound?**
A. h ≤ ~1.44 log₂ n, so all operations are O(log n) worst case.

**Q5. Which imbalance cases need a double rotation?**
A. Left-Right and Right-Left. Left-Left and Right-Right need one rotation.

**Q6. How many rotations can one insert trigger?**
A. At most one fix (single or double rotation), at the lowest unbalanced ancestor.

**Q7. Why are B-trees used for databases?**
A. Wide nodes (hundreds of keys) mean few disk reads: branching 500 ⇒ 10⁹ keys at height 4. (Bayer & McCreight, 1972)

**Q8. How does a skip list get O(log n)?**
A. Each element is promoted to the next level with probability ½; search drops level by level. Expected O(log n). (Pugh, 1990) Redis sorted sets use them.

**Q9. Which balanced tree do Java TreeMap and C++ std::map use?**
A. Red-black trees.

**Q10. Hash table or BST for "next larger key"?**
A. BST: hash tables do not keep keys in order.
`,
  ),
  faqHtml: doc(
    'faqHtml',
    'CS201_Midterm_FAQ.html',
    'text/html',
    htmlPage(
      'CS201 · Midterm FAQ',
      `<h1>Midterm FAQ</h1>
<div class="sub">CS201 · built from this week's most common doubts and the lecture summaries · generated by Notes Maker</div>
<h2>Logistics</h2>
<table>
<tr><th>When / where</th><td>Next Tuesday, 10:00, main hall</td></tr>
<tr><th>Syllabus</th><td>Lectures 1–5, plus BFS and DFS from lecture 6. <b>Dijkstra and Bellman-Ford are not on the midterm.</b></td></tr>
<tr><th>Allowed</th><td>Closed book; one handwritten A4 sheet, both sides.</td></tr>
</table>
<h2>Top doubts this week</h2>
<details open><summary>Is hashing always O(1)? <span class="tag">hashing</span></summary>
<p>No. O(1) is the <i>expected</i> cost with a good (or universal) hash function and a bounded load factor. The worst case is Θ(n) when every key collides. Always say "expected" in answers.</p></details>
<details><summary>Chaining vs open addressing? <span class="tag">hashing</span></summary>
<p>Chaining tolerates α &gt; 1 and simple deletes; open addressing is cache-friendly but needs α below ~0.7 and tombstones for deletes.</p></details>
<details><summary>How do I do AVL inserts without mistakes? <span class="tag">trees</span></summary>
<p>Insert as in a BST, recompute heights bottom-up, fix the <b>lowest</b> unbalanced ancestor: LL/RR → single rotation, LR/RL → double rotation. One fix per insert.</p></details>
<details><summary>Why not BFS for weighted graphs? <span class="tag">graphs</span></summary>
<p>BFS minimises the number of edges, not total weight. A two-edge path of weight 3 beats a one-edge path of weight 4.</p></details>
<details><summary>O vs Θ in answers? <span class="tag">notation</span></summary>
<p>If asked for a tight bound, give Θ. O alone is an upper bound and can be loose.</p></details>
<details><summary>Which master theorem case? <span class="tag">recurrences</span></summary>
<p>Compare f(n) with n^(log_b a): smaller → case 1, equal → case 2 (extra log n), larger + regularity → case 3. Check the first three levels of the recursion tree.</p></details>
<footer>Sources: Xyne's weekly doubts summary in #ta-room; Lecture 1, 2, 4, 5 and 6 summaries in #lectures.</footer>`,
    ),
  ),
  dijkstraTrace: doc(
    'dijkstraTrace',
    'CS201_Dijkstra_Trace.md',
    'text/markdown',
    `# Dijkstra trace — Lecture 6 example

Graph (directed, non-negative): A→B (4), A→C (1), C→B (2), B→D (1). Source: A.

| Step | Extract-min | Finalised dist | Relaxations | Priority queue after |
|---|---|---|---|---|
| 0 | — | — | init: d(A)=0, others ∞ | (A,0) |
| 1 | A | d(A)=0 | B: ∞→4, C: ∞→1 | (C,1) (B,4) |
| 2 | C | d(C)=1 | B: 4→3 (via C) | (B,3) |
| 3 | B | d(B)=3 | D: ∞→4 | (D,4) |
| 4 | D | d(D)=4 | — | empty |

**Shortest paths:** A→C→B (3), A→C→B→D (4). The direct edge A→B (4) is never part of a shortest path.

**Cost:** O((V + E) log V) with a binary heap.
**Caveat:** fails with negative edges (a finalised vertex is never revisited) — use Bellman-Ford, O(VE).
`,
  ),
  cheatsheetHtml: doc(
    'cheatsheetHtml',
    'CS201_Midterm_Cheat_Sheet.html',
    'text/html',
    htmlPage(
      'CS201 · One-page cheat sheet (L1–L6)',
      `<h1>CS201 one-page cheat sheet</h1>
<div class="sub">Lectures 1–6 · dense, exam-style · generated by Notes Maker</div>
<div class="grid">
<div class="card"><h3>L1 · Asymptotics</h3>
f = O(g) ⇔ ∃c,n₀: f ≤ c·g ∀n ≥ n₀. Θ = O + Ω. Ladder: 1 &lt; log n &lt; √n &lt; n &lt; n log n &lt; n² &lt; 2ⁿ &lt; n!. Log base irrelevant. Doubling loop = log n.</div>
<div class="card"><h3>L2 · Merge sort &amp; recurrences</h3>
T(n) = 2T(n/2) + n = Θ(n log n). Master: compare f with n^(log_b a): &lt; case 1, = case 2 (×log n), &gt; case 3 (+regularity). Stable, Θ(n) extra. Comparison sorts: Ω(n log n).</div>
<div class="card"><h3>L3 · Quicksort</h3>
Worst Θ(n²) (sorted + first pivot: T(n−1)+n). Random pivot ⇒ expected Θ(n log n) on every input. In place, not stable. Hoare ≈ 3× fewer swaps than Lomuto. 3-way partition for duplicates.</div>
<div class="card"><h3>L4 · Hashing</h3>
α = n/m. Chaining: O(1+α) expected. Double + rehash ⇒ O(1) amortized. Universal: Pr[collide] ≤ 1/m. Linear probing: keep α &lt; 0.7, tombstones on delete. Worst case Θ(n). No order queries.</div>
<div class="card"><h3>L5 · Trees</h3>
BST ops O(h). Sorted inserts ⇒ h = n. AVL: |h_L − h_R| ≤ 1, h ≤ 1.44 log n; LL/RR single, LR/RL double rotation, one fix per insert. B-tree: wide nodes for disk. Skip list: expected O(log n).</div>
<div class="card"><h3>L6 · Graphs</h3>
Adj list Θ(V+E). BFS (queue) O(V+E), unweighted shortest paths. DFS O(V+E): cycles, topo sort (reverse finish, DAG only), SCCs. Dijkstra: non-negative weights, O((V+E) log V) — <b>not on midterm</b>.</div>
</div>
<h2>Midterm</h2>
<p>Next Tuesday 10:00, main hall · L1–L5 + BFS/DFS · closed book, one handwritten A4 sheet.</p>
<footer>Sources: Lecture 1–6 meeting insights from #lectures.</footer>`,
    ),
  ),
};
