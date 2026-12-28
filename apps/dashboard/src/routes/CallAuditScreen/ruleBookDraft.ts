import { CALL_AUDIT_LIMITS } from '@xyne/shared';
import type { RuleBook, RuleBookInput } from '@/services/clients/callAuditApi';

/** A rule while it is edited: `key` tells it apart on the page, `id` is there once it is saved. */
export interface RuleDraft {
  key: string;
  id?: string;
  name: string;
  content: string;
}

export interface RuleBookDraft {
  name: string;
  description: string;
  rules: RuleDraft[];
}

export const BOOK_NAME_FIELD = 'rule-book-name';
export const BOOK_DESCRIPTION_FIELD = 'rule-book-description';
export const ADD_RULE_FIELD = 'rule-book-add-rule';
export const ruleFieldId = (key: string, field: 'name' | 'content'): string => `${key}-${field}`;

let ruleCount = 0;
export const newRule = (rule: Omit<RuleDraft, 'key'> = { name: '', content: '' }): RuleDraft => ({
  ...rule,
  key: `rule-${++ruleCount}`,
});

/** The book as a draft; without one, a blank draft with room for the first rule. */
export const draftOf = (book: RuleBook | null): RuleBookDraft => ({
  name: book?.name ?? '',
  description: book?.description ?? '',
  rules: book ? book.rules.map(rule => newRule(rule)) : [newRule()],
});

export const toInput = (draft: RuleBookDraft): RuleBookInput => ({
  name: draft.name.trim(),
  description: draft.description.trim(),
  rules: draft.rules.map(({ id, name, content }) => ({
    ...(id && { id }),
    name: name.trim(),
    content: content.trim(),
  })),
});

export const isChanged = (draft: RuleBookDraft, saved: RuleBookDraft): boolean =>
  JSON.stringify(toInput(draft)) !== JSON.stringify(toInput(saved));

/** What is wrong with a value, if anything. `missing` is what to say when it is empty. */
const problem = (value: string, max: number, missing?: string): string | undefined => {
  const { length } = value.trim();
  if (length === 0) return missing;
  return length > max ? `Too long: ${length} of ${max} characters` : undefined;
};

/** What stops the draft from being saved, by the id of the field it is about, from the top down. */
export const draftErrors = ({
  name,
  description,
  rules,
}: RuleBookDraft): Record<string, string> => {
  const limits = CALL_AUDIT_LIMITS;
  const found: [string, string | undefined][] = [
    [BOOK_NAME_FIELD, problem(name, limits.bookName, 'Give the rule book a name')],
    [BOOK_DESCRIPTION_FIELD, problem(description, limits.bookDescription)],
    ...rules.flatMap((rule): [string, string | undefined][] => [
      [
        ruleFieldId(rule.key, 'name'),
        problem(rule.name, limits.ruleName, 'Give the rule a short name'),
      ],
      [
        ruleFieldId(rule.key, 'content'),
        problem(rule.content, limits.ruleContent, 'Write what the rule says'),
      ],
    ]),
    [ADD_RULE_FIELD, rules.length === 0 ? 'Add at least one rule' : undefined],
  ];
  return Object.fromEntries(found.filter((entry): entry is [string, string] => !!entry[1]));
};
