// DISABLED (go-live fa30d7-10): SAM's meet summary reaches the backend as plain text. Re-enable (uncomment) once it arrives as unreadableString() through an encrypting service.
export {};

// /**
//  * Meet Callback Controller
//  * Formats the SAM service's Google Meet result (the callback itself is the typed route
//  * api/meet: POST /api/meet/callback), posted as a reply in the xyne-spaces conversation thread
//  * 
//  * Uses Markdown format matching the existing Xyne call summary style
//  * (see transcriptService.ts for reference)
//  */
//
// import type { api, RouteBody } from '@xyne/spec';
//
// /** The SAM callback's payload, as its contract checks it (unknown `result` fields kept). */
// export type MeetCallbackPayload = RouteBody<typeof api.meet.callback>;
//
// export class MeetCallbackController {
//   /**
//    * Format the SAM response into Markdown (matching Xyne call summary format)
//    * This format is rendered by the frontend's Markdown component with special styling
//    */
//   formatMeetResponseMarkdown(payload: MeetCallbackPayload, meetCode: string): string {
//     const meetUrl = `https://meet.google.com/${meetCode}`;
//
//     if (payload.status === 'failed') {
//       return `## Google Meet Processing Failed
//
// **Meeting:** [${meetCode}](${meetUrl})
//
// **Status:** ❌ Failed
//
// **Error:** ${payload.error || payload.message || 'Unknown error'}
//
// Please try processing the meeting again or contact support.`;
//     }
//
//     if (payload.status === 'processing') {
//       return `## Google Meet Processing In Progress
//
// **Meeting:** [${meetCode}](${meetUrl})
//
// **Status:** ⏳ Processing
//
// The meeting is still being processed. You will receive an update when it's complete.`;
//     }
//
//     // Completed status - build Markdown content matching Xyne call summary format
//     const result = payload.result || {};
//     const parts: string[] = [];
//
//     // Summary section
//     parts.push('## Summary:');
//     if (result.summary) {
//       parts.push(result.summary);
//     } else {
//       parts.push('No summary available.');
//     }
//     parts.push('');
//
//     // Key outcomes section
//     parts.push('## Key outcomes:');
//     if (result.keyOutcomes && result.keyOutcomes.length > 0) {
//       result.keyOutcomes.forEach((outcome, index) => {
//         parts.push(`${index + 1}. ${outcome}`);
//       });
//     } else {
//       parts.push('1. No key outcomes recorded');
//     }
//     parts.push('');
//
//     // Action Items section
//     parts.push('## Action Items:');
//     if (result.actionItems && result.actionItems.length > 0) {
//       result.actionItems.forEach((item) => {
//         parts.push(`- ${item}`);
//       });
//     } else {
//       parts.push('- None');
//     }
//     parts.push('');
//
//     // Participants section
//     parts.push('## Participants:');
//     if (result.participants && result.participants.length > 0) {
//       result.participants.forEach((participant) => {
//         parts.push(`- ${participant}`);
//       });
//     } else {
//       parts.push('- No participants recorded');
//     }
//
//     return parts.join('\n');
//   }
// }
//
// export const meetCallbackController = new MeetCallbackController();
