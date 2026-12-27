/**
 * Where claw-auth's replies hold stored texts (`⟦text⟧` markers): the one list both browser API
 * layers open by. A marker in any other field stays as it came, so nothing a page sends back with
 * those fields (a name, a description, a setting) carries an opened text. Its columns are
 * claw-auth's (COLUMNS in lib/data-plane.ts), a config's texts configTexts'.
 */
import { configTexts } from "./agent-config-texts.js";
import { isTextMarker } from "./text-refs.js";

/** A field that is one text. */
const TEXT = "text";
/** An agent's config. */
const CONFIG = "config";
/** A proposal: one text, or a drafted agent as JSON whose `systemPrompt` is one. */
const PROPOSAL = "proposal";
/** Every key of an object keyed by id. */
const EACH = "*";

type Shape = typeof TEXT | typeof CONFIG | typeof PROPOSAL | { readonly [field: string]: Shape };

const FILE = { content: TEXT } as const;
const SKILL = { content: TEXT, files: FILE } as const;
const JOB = { task: TEXT, context: TEXT, label: TEXT } as const;
const RUN = { ratingComment: TEXT, scheduledJob: JOB } as const;
const LOOP = { instruction: TEXT, judgeQuestion: TEXT } as const;

/** By what a reply holds: one row, or a list of them. */
const SHAPES = {
  agent: { systemPrompt: TEXT, config: CONFIG, skills: { skill: SKILL } },
  promptVersions: { versions: { systemPrompt: TEXT, note: TEXT } },
  draftPrompt: { systemPrompt: TEXT },
  agentRequest: { reviewNote: TEXT, proposedContent: PROPOSAL, baseContent: TEXT },
  skill: SKILL,
  skillFile: FILE,
  skillRequest: { note: TEXT },
  importedSkills: { imported: SKILL },
  subagent: { systemPrompt: TEXT, samples: TEXT, evalReport: TEXT },
  job: JOB,
  jobRows: { rows: JOB },
  run: RUN,
  runDetail: { run: RUN },
  ratings: { [EACH]: { comment: TEXT } },
  sentiment: { sentiment: { recentComments: { comment: TEXT } } },
  connector: { connectorMeta: { publishReviewNote: TEXT } },
  delegation: { requestReason: TEXT },
  loop: LOOP,
  designSystem: { designMd: TEXT, tokensCss: TEXT },
  instructions: { instructions: TEXT },
  memoryFiles: { content: TEXT, file: FILE, files: FILE },
} as const satisfies Record<string, Shape>;

export type StoredTexts = keyof typeof SHAPES;

/** A stored text's marker in a reply, and how its text takes the marker's place. */
export interface TextPlace {
  marker: string;
  set: (text: string) => void;
}

/** The markers in `value`, a reply holding `kind`, at the fields that hold stored texts. `set` writes into `value`. */
export function textPlaces(value: unknown, kind: StoredTexts): TextPlace[] {
  const root = { value };
  return placesIn(root, "value", SHAPES[kind]);
}

function placesIn(holder: Record<string, unknown>, field: string, shape: Shape): TextPlace[] {
  const value = holder[field];
  if (Array.isArray(value)) return typeof shape === "string" ? [] : value.flatMap((_, i) => placesIn(value as unknown as Record<string, unknown>, String(i), shape));
  if (shape === TEXT || (shape === PROPOSAL && isTextMarker(value))) return isTextMarker(value) ? [{ marker: value, set: (text) => void (holder[field] = text) }] : [];
  if (shape === PROPOSAL) return proposedPrompt(holder, field);
  if (typeof value !== "object" || value === null) return [];
  if (shape === CONFIG) return configPlaces(value);
  const inside = value as Record<string, unknown>;
  return Object.entries(shape).flatMap(([key, of]) => (key === EACH ? Object.keys(inside) : [key]).flatMap((k) => placesIn(inside, k, of as Shape)));
}

function configPlaces(config: object): TextPlace[] {
  let texts: ReturnType<typeof configTexts>;
  try {
    texts = configTexts(config);
  } catch {
    return []; // a list entry without an id of its own: no save of claw-auth's makes one
  }
  return texts.flatMap(({ holder, field }) => placesIn(holder, field, TEXT));
}

function proposedPrompt(holder: Record<string, unknown>, field: string): TextPlace[] {
  let spec: unknown;
  try {
    spec = JSON.parse(String(holder[field]));
  } catch {
    return [];
  }
  if (typeof spec !== "object" || spec === null) return [];
  return placesIn(spec as Record<string, unknown>, "systemPrompt", TEXT).map(({ marker, set }) => ({
    marker,
    set: (text) => {
      set(text);
      holder[field] = JSON.stringify(spec);
    },
  }));
}
