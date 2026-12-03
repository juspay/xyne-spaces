/**
 * Compose templates added for area 2 of the unreadable-db conversion. Each one:
 * `export const fooTemplate = defineComposeTemplate({ name: 'foo', inputs: z.object({ … }), build })`
 * and an entry `foo: fooTemplate` below; compose.ts registers them all (COMPOSE_TEMPLATES).
 */
import { z } from 'zod';
import { defineComposeTemplate } from '../composeDefine.js';
import { unreadableString } from '../unreadable-string.js';
import { UNKNOWN_GROUP_MARKER, replaceUnknownGroupMentions } from '../../utils/unknownGroupMentions.js';

/**
 * Imported Slack HTML (Message.content, Conversation.initial_message_md) with its
 * `<span>@unknown group</span>` mentions replaced by the resolved groups' spans
 * (replaceUnknownGroupMentions). `groups` are the resolved groups in order of first appearance in
 * the original Slack text, each with its mention count there.
 */
export const area2UnknownGroupMentionsTemplate = defineComposeTemplate({
  name: 'area2UnknownGroupMentions',
  inputs: z.object({
    html: unreadableString(),
    groups: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        alias: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        count: z.number().int().nonnegative(),
      }),
    ),
  }),
  build: (inputs) => replaceUnknownGroupMentions(inputs.html, inputs.groups),
});

/**
 * Whether stored HTML still holds an "@unknown group" mention, asked without reading it: the text
 * with that marker removed. Composed with `current` set to the same stored value, the result is
 * `unchanged` exactly when the marker is absent. The value itself is never stored. The marker is
 * fixed here (not an input) so the template answers only this one question.
 */
export const area2UnknownGroupProbeTemplate = defineComposeTemplate({
  name: 'area2UnknownGroupProbe',
  inputs: z.object({ html: unreadableString() }),
  build: (inputs) => inputs.html.split(UNKNOWN_GROUP_MARKER).join(''),
});

export const AREA_2_TEMPLATES = {
  area2UnknownGroupMentions: area2UnknownGroupMentionsTemplate,
  area2UnknownGroupProbe: area2UnknownGroupProbeTemplate,
} as const;
