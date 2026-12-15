import { ActivityType } from '../zero/types.js';

/**
 * A ticket activity as the UI reads it. A CUSTOM_FIELD_TEXT row (a STRING custom field's change,
 * sealed like a DESCRIPTION row) holds its `{ field: 'customField', fieldName, oldValue, newValue }`
 * as JSON text, decrypted on the way in: it reads as the METADATA `customField` row it stands for.
 */
export function readableTicketActivity<T extends { activityType: string; value: unknown }>(activity: T): T {
  if (activity.activityType !== ActivityType.CUSTOM_FIELD_TEXT || typeof activity.value !== 'string') return activity;
  try {
    return { ...activity, activityType: ActivityType.METADATA, value: JSON.parse(activity.value) as unknown };
  } catch {
    return activity;
  }
}
