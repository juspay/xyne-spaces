// Who is who across call exports. A call lists its invitees (Spaces id, display name, email), but
// half the calls list nobody and the transcript only has speaker names as speech-to-text wrote them
// ("Venkatesan Sivasubramanian" for the Spaces user "Venkatesan S", "Shivral Somani" for
// "Shivral ᓚᘏᗢ"). This builds one directory of people from every export, merges accounts that
// are one person, and resolves a speaker name to a Spaces id: the access list of a call.
//
// Merge rules, most certain first (each merge records its reason for review):
//   1. the same email (case-insensitive);
//   2. the same email name at another domain, with the same first name ("utkarsh.pandey@juspay.in"
//      and "utkarsh.pandey@nammayatri.in", both "Utkarsh");
//   3. an email name that only adds digits, when one of the two accounts is deactivated
//      ("shubham.dhamija2@", named "deactivated bug"). A numbered email on an active account with
//      another name is a different person with the same name ("utkarsh.pandey.002@").
// A speaker matches a person on display-name or email-name words; the best unique match wins,
// invitees of the call win ties, and anything still ambiguous stays unmatched (never guessed).

export interface Person {
  /** Canonical Spaces user id. */
  id: string;
  /** Every Spaces id that is this person (the canonical one first). */
  ids: string[];
  names: string[];
  emails: string[];
  calls: number;
}

export interface Merge {
  into: string;
  from: string;
  reason: string;
}

export interface Invitee {
  id: string;
  name?: string | null;
  email?: string | null;
}

export interface Resolution {
  id: string | null;
  /** exact | email | invitee | words | ambiguous | none | bot */
  how: string;
  candidates?: string[];
}

/** Lowercase letters and digits only: "Shivral ᓚᘏᗢ" → "shivral", "Venkatesan S {HOST}" → "venkatesan s". */
export function normalizeName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\{[^}]*\}/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const emailName = (email: string) => normalizeName(email.split("@")[0] ?? "");
const emailDomain = (email: string) => (email.split("@")[1] ?? "").toLowerCase();
const words = (s: string) => s.split(" ").filter(Boolean);
const isDeactivated = (p: { names: string[]; emails: string[] }) =>
  p.names.some((n) => /deactivated/i.test(n)) || p.emails.some((e) => /deactivated/i.test(e));
/** Bots and service speakers: the recorder, Xyne itself, ids like "sttbv_pub_0". */
const isBot = (name: string) => /^xyne\b/i.test(name.trim()) || /_|\d/.test(name);

export class PeopleDirectory {
  private byId = new Map<string, { names: Map<string, number>; emails: Set<string>; calls: number }>();
  private canonical = new Map<string, string>();
  readonly merges: Merge[] = [];

  add(inv: Invitee): void {
    if (!inv.id) return;
    const e = this.byId.get(inv.id) ?? { names: new Map(), emails: new Set(), calls: 0 };
    if (inv.name?.trim()) e.names.set(inv.name.trim(), (e.names.get(inv.name.trim()) ?? 0) + 1);
    if (inv.email?.trim()) e.emails.add(inv.email.trim().toLowerCase());
    e.calls++;
    this.byId.set(inv.id, e);
  }

  /** Run once all invitees are added. */
  finish(): void {
    const ids = [...this.byId.keys()];
    const parent = new Map(ids.map((id) => [id, id]));
    const find = (id: string): string => (parent.get(id) === id ? id : find(parent.get(id)!));
    const union = (a: string, b: string, reason: string) => {
      const [ra, rb] = [find(a), find(b)];
      if (ra === rb) return;
      parent.set(rb, ra);
      this.merges.push({ into: a, from: b, reason });
    };
    const info = (id: string) => {
      const e = this.byId.get(id)!;
      return { names: [...e.names.keys()], emails: [...e.emails] };
    };
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const [a, b] = [info(ids[i]!), info(ids[j]!)];
        for (const ea of a.emails) {
          for (const eb of b.emails) {
            const [na, nb] = [emailName(ea), emailName(eb)];
            const firstA = words(normalizeName(a.names[0] ?? na))[0];
            const firstB = words(normalizeName(b.names[0] ?? nb))[0];
            if (ea === eb) union(ids[i]!, ids[j]!, `same email ${ea}`);
            else if (na === nb && emailDomain(ea) !== emailDomain(eb) && firstA === firstB)
              union(ids[i]!, ids[j]!, `same email name "${na}" at ${emailDomain(ea)} and ${emailDomain(eb)}, same first name`);
            else if (
              (isDeactivated(a) || isDeactivated(b)) &&
              na.replace(/\s*\d+$/, "") === nb.replace(/\s*\d+$/, "") &&
              na !== nb
            )
              union(ids[i]!, ids[j]!, `deactivated duplicate account (${ea} / ${eb})`);
          }
        }
      }
    }
    // Canonical id per group: an active account first, then the one on most calls.
    const groups = new Map<string, string[]>();
    for (const id of ids) groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
    for (const members of groups.values()) {
      const best = [...members].sort((x, y) => {
        const dx = isDeactivated(info(x)) ? 1 : 0;
        const dy = isDeactivated(info(y)) ? 1 : 0;
        return dx - dy || this.byId.get(y)!.calls - this.byId.get(x)!.calls;
      })[0]!;
      for (const m of members) this.canonical.set(m, best);
    }
    for (const m of this.merges) {
      m.into = this.canonical.get(m.into)!;
      m.from = m.from === m.into ? this.canonical.get(m.from)! : m.from;
    }
  }

  canonicalId(id: string): string {
    return this.canonical.get(id) ?? id;
  }

  people(): Person[] {
    const out = new Map<string, Person>();
    for (const [id, e] of this.byId) {
      const c = this.canonicalId(id);
      const p = out.get(c) ?? { id: c, ids: [c], names: [], emails: [], calls: 0 };
      if (id !== c) p.ids.push(id);
      for (const n of e.names.keys()) if (!p.names.includes(n)) p.names.push(n);
      for (const em of e.emails) if (!p.emails.includes(em)) p.emails.push(em);
      p.calls += e.calls;
      out.set(c, p);
    }
    return [...out.values()];
  }

  /** The best display name: the most used one that isn't a deactivated placeholder. */
  displayName(id: string): string {
    const p = this.people().find((x) => x.id === this.canonicalId(id));
    return p?.names.find((n) => !/deactivated/i.test(n)) ?? p?.names[0] ?? id;
  }

  /** Resolve a speaker name to a canonical Spaces id; invitees of the call (canonical ids) win ties. */
  resolve(speaker: string, invitees: string[] = []): Resolution {
    if (isBot(speaker)) return { id: null, how: "bot" };
    const s = normalizeName(speaker);
    if (!s) return { id: null, how: "none" };
    const people = this.people();
    const inCall = new Set(invitees.map((i) => this.canonicalId(i)));
    const pick = (ids: string[], how: string): Resolution | null => {
      const unique = [...new Set(ids)];
      if (unique.length === 1) return { id: unique[0]!, how };
      const local = unique.filter((i) => inCall.has(i));
      if (local.length === 1) return { id: local[0]!, how: `${how}+invitee` };
      return unique.length ? { id: null, how: "ambiguous", candidates: unique.map((i) => this.displayName(i)) } : null;
    };
    // 1. The whole name equals a display name or an email name.
    const exact = pick(people.filter((p) => p.names.some((n) => normalizeName(n) === s)).map((p) => p.id), "exact");
    if (exact?.id) return exact;
    const byEmail = pick(people.filter((p) => p.emails.some((e) => emailName(e) === s || emailName(e).replace(/ /g, "") === s.replace(/ /g, ""))).map((p) => p.id), "email");
    if (byEmail?.id) return byEmail;
    // 2. Word overlap with display names and email names. A full word matches when equal, or as a
    //    prefix of 4+ letters ("rushi" / "rushikesh"); an initial matches a word it starts
    //    ("s" / "sivasubramanian") and counts half. Each word of the candidate is used once, so the
    //    "S" of "Venkatesan S" cannot match both words of "Suryansh Srivastava".
    const sw = words(s);
    const full = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
    const initial = (a: string, b: string) => (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));
    const score = (p: Person) => {
      let best = 0;
      for (const cand of [...p.names.map(normalizeName), ...p.emails.map(emailName)]) {
        const cw = words(cand);
        // Joined words: "mohankumar" = "mohan kumar".
        if (cw.join("") === sw.join("")) {
          best = Math.max(best, 2 * sw.length + 2);
          continue;
        }
        const used = new Set<number>();
        let strong = 0;
        let weak = 0;
        let firstMatched = false;
        for (const [wi, w] of sw.entries()) {
          let ci = cw.findIndex((c, i) => !used.has(i) && full(w, c));
          if (ci >= 0) strong++;
          else if ((ci = cw.findIndex((c, i) => !used.has(i) && initial(w, c))) >= 0) weak++;
          if (ci >= 0) {
            used.add(ci);
            if (wi === 0) firstMatched = true;
          }
        }
        // A real word must match, and either the first word or two real words must
        // ("Mohamed Ameer Noufil N" = ameer.noufil): otherwise "Sai" alone matches every Sai.
        if (strong >= 1 && (firstMatched || strong >= 2)) best = Math.max(best, 2 * strong + weak);
      }
      return best;
    };
    const scored = people.map((p) => ({ id: p.id, n: score(p) })).filter((x) => x.n > 0);
    if (!scored.length) return { id: null, how: "none" };
    const top = Math.max(...scored.map((x) => x.n));
    // One matching word of a longer name (score 2: "Utkarsh Pandey" vs some Utkarsh) is only enough
    // when the call's invitees settle it; a word plus an initial (3) or two words (4+) stand alone.
    const atTop = scored.filter((x) => x.n === top).map((x) => x.id);
    if (top < 3 && sw.length > 1) return pick(atTop.filter((i) => inCall.has(i)), "words") ?? { id: null, how: "none" };
    return pick(atTop, "words") ?? { id: null, how: "none" };
  }
}
