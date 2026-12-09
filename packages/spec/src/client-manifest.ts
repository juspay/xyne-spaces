// The client manifest, computed from the contracts: per client, one rule per route or mutator
// whose body has an unreadableString() field, listing the body fields sent as plaintext. A client
// encrypts every field of such a body the rule does not list. Nothing here is written by hand: a
// rule changes when its contract does.
import { GATEWAY_ANSWERS } from './contract/gateway-answers.js';
import { api, auth } from './contract/api/index.js';
import { mutatorContracts } from './contract/mutators.js';
import { requestContractOf, routeContracts } from './core/api-route.js';
import type { RequestContract } from './core/define.js';

/** `default`: a signed-in user's client (routes with a `session` login, and every mutator). `apps`: a bot, and the replies of outside services. */
export type ClientManifestTag = 'default' | 'apps';

export type ClientManifestRule = {
  type: 'REQUEST' | 'MUTATOR';
  /** `"<METHOD> /path"` for REQUEST, the mutator's name for MUTATOR. */
  value: string;
  /** The top-level body fields sent as plaintext, in the schema's order. */
  plaintextFields: string[];
};

function plaintextFields(contract: RequestContract): string[] {
  return Object.keys(contract.schema.shape).filter((field) => !contract.unreadableFields.includes(field));
}

// Routes that differ only in a parameter's name are one route. A literal segment sorts before a
// parameter, so "/tickets/claw" comes before "/tickets/:ticketId".
function sortKey(rule: ClientManifestRule): string {
  return `${rule.type} ${rule.type === 'REQUEST' ? rule.value.replace(/:[^/]+/g, '￿') : rule.value}`;
}

/** The rules of every client, sorted. Throws when two contracts give the same rule. */
export function clientManifestRules(): Record<ClientManifestTag, ClientManifestRule[]> {
  const rules: Record<ClientManifestTag, ClientManifestRule[]> = { default: [], apps: [] };

  for (const [name, contract] of Object.entries(mutatorContracts)) {
    rules.default.push({ type: 'MUTATOR', value: name, plaintextFields: plaintextFields(contract) });
  }
  for (const contract of routeContracts(api)) {
    const request = requestContractOf(contract);
    if (!request) continue;
    const login = auth.of(contract);
    if (login !== 'session' && login !== 'app' && login !== 'slack-app') {
      throw new Error(`[client-manifest] ${contract.key} has an unreadable body field and the login "${login}": no client manifest covers it`);
    }
    rules[login === 'session' ? 'default' : 'apps'].push({ type: 'REQUEST', value: contract.key, plaintextFields: plaintextFields(request) });
  }
  for (const answer of Object.values(GATEWAY_ANSWERS)) {
    rules.apps.push({ type: 'REQUEST', value: `POST ${answer.path}`, plaintextFields: plaintextFields(answer.contract) });
  }

  for (const [tag, list] of Object.entries(rules)) {
    list.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
    const twice = list.find((rule, index) => index > 0 && sortKey(rule) === sortKey(list[index - 1]));
    if (twice) throw new Error(`[client-manifest] ${tag}: two contracts give the rule "${twice.type} ${twice.value}"`);
  }
  return rules;
}

/** One rule as its one line of text: what a manifest's hash is taken over, so the form is fixed. */
export function formatClientManifestRule({ type, value, plaintextFields }: ClientManifestRule): string {
  return `{"type": ${JSON.stringify(type)}, "value": ${JSON.stringify(value)}, "plaintextFields": [${plaintextFields.map((field) => JSON.stringify(field)).join(', ')}]}`;
}
