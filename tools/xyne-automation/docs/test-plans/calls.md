# Calls: Test Cases

Source: feature inventory of `apps/dashboard` + `apps/backend` (2026-12-23).

## How calls work

- **Model**: every call belongs to a channel. DM/group calls are channel calls on the DM channel
  (`findOrCreateDMChannel`, `apps/backend/src/controllers/callController.ts:421`).
  `CallType` = AUDIO | VIDEO | HEADLESS (note-taker). `CallStatus` = PENDING → ACTIVE/IN_PROGRESS → ENDED
  (scheduled: SCHEDULED, cancelled: CANCELLED). Participant `InvitationResponse` = INVITED | REQUESTED |
  ACCEPTED | DECLINED | LEFT | MISSED.
- **Start**: `POST /api/calls/initiate`. If the channel already has a live call, the backend returns a token
  for that call (`callController.ts:466`). Otherwise it writes a PENDING `Call` row, creates the LiveKit room,
  dispatches the transcription agent and returns a token.
- **Activation**: the client connects to LiveKit → `participant_joined` webhook (`/api/livekit/webhook`) →
  `callActivationService.activatePendingCall` (`services/callActivationService.ts:39`) creates participants,
  the conversation and the channel system message in one transaction, then rings invitees.
  **The `join-button` and "A call is going on" only appear after this webhook.**
- **Ringing**: `callSideEffectService.handleParticipantInvited` sends an INCOMING_CALL push and adds a timeout
  job (`callTimeoutWorker`). If nobody answers, the timeout marks the participant MISSED. Accepting is
  implicit (joining LiveKit). Declining is `POST /api/calls/:callId/decline`.
- **End**: last `participant_left`, `room_finished`, or host `POST /:callId/end-for-all`. On end: recordings
  stop, missed-call notifications go out, transcript processing runs.
- **Other**: host controls (`mute-participant`, `mute-all`, `remove-participant`, `host-controls`), join
  requests (`request-to-join` → Admit/Decline), external guest lobby (`/api/call-lobby/:externalId`),
  in-call chat (`/api/calls/chat/:externalId/messages`), recordings (LiveKit egress), summaries, notes
  canvas, scheduled and recurring calls (`/api/calls/schedule`, `/api/calls/series`), backgrounds.

## Test stack

- `docker-compose.test.yml` runs a real LiveKit (`--dev`, key `localdevkey`). Webhooks reach the backend
  through the `host.docker.internal` alias.
- Browsers launch with `--use-fake-ui-for-media-stream` / `--use-fake-device-for-media-stream` and are granted
  `microphone` + `camera` (`tests/shared/support/browser-manager.ts`). Real calls between several browsers work.
- No test endpoint seeds calls. Options:
  - **Live**: start the call in the UI (wait up to 60s for `call-window`).
  - **Scheduled via API**: `POST /api/calls/schedule` (future `startsAt`) / `POST /api/calls/series` create
    SCHEDULED rows, participants and the chat pill without touching LiveKit.
  - **History/details**: run a short real call in the scenario's own channel, then end it.

## Legend

- **P0** must-have regression, **P1** important, **P2** nice-to-have / edge.
- **Auto**:
  - **Ready**: doable with existing steps/selectors (`browser.steps.ts`, existing testids).
  - **Step**: needs a small new step or concept (`calls.cpt`).
  - **Testid**: needs a `data-testid` added in the dashboard (use `data-track-name` / `aria-label` meanwhile).
  - **Fixture**: needs fixture/API support (scheduled call via API, own channel, dedicated users).
  - **Manual**: keep manual (push, Electron, mobile, egress/recording, AI output quality).

## Prerequisites

### 1. Parallel safety (blocker)

`initiate` joins any live call in the channel, so two scenarios calling in `channel-1` or `dm-1` at the same
time land in the **same call**. The current `01_channel-calls.spec` and `02_dm-calls.spec` each run two
scenarios on the same baseline channel/DM.

- Each scenario creates its own channel:
  `creating private channel <channelAlias> via API for user <userAlias> in project "project-1" with members <memberAliases>`.
- Give calls their own catalog users (e.g. add `user-19`+ to `fixtures/catalog.json`) and document them in
  `AGENTS.md` under "User catalog".
- Keep the baseline channel/DM read-only and don't start calls in them.

### 2. Broken steps in `calls.steps.ts`

These target testids that don't exist in the dashboard. Rewrite or delete them:

| Step selector | Reality |
|---|---|
| `participants-button` | panel opens from `add-participant-button` / `ParticipantsPill` |
| `call-history-item` | history row is `CallCard` with no testid (`routes/CallHistoryScreen/CallCard.tsx:225`) |
| `call-search-input` | Lexical input, placeholder "Search title, @user, #channel" (`CallHistorySearchPanel.tsx:244`) |
| `mute-user-button` | per-participant "More actions for {name}" → "Mute {name}" (`ParticipantsSidebar.tsx:321-333`) |

### 3. Missing testids

| Element | Selector for now | File |
|---|---|---|
| Incoming call Accept | `[data-track-name='ACCEPT_INCOMING_CALL']` / `aria-label='Accept call'` | `IncomingCall/IncomingCallActions.tsx:86` |
| Incoming call Decline | `[data-track-name='REJECT_INCOMING_CALL']` / `aria-label='Decline call'` | `IncomingCall/IncomingCallActions.tsx:60` |
| End for everyone | `[data-track-name='END_CALL_FOR_EVERYONE']` | `EndCallModal` |
| Just leave the call | `[data-track-name='END_CALL_LEAVE_SELF']` | `EndCallModal` |
| Confirm-call Cancel | `[data-track-name='CANCEL_START_CALL']` | `CallConfirmationModal` |
| Admit / Decline request | `APPROVE_LOBBY_REQUEST` / `REJECT_LOBBY_REQUEST` | `ParticipantsSidebar.tsx:416-441` |
| Participant menu / Mute / Remove | aria "More actions for {name}", `MUTE_PARTICIPANT`, `REMOVE_PARTICIPANT` | `ParticipantsSidebar.tsx:321-346` |
| Screen share | `TOGGLE_SCREEN_SHARE` | `CallControls/CallControls.tsx:617` |
| Call chat | `TOGGLE_CALL_CHAT` | `CallControls/CallControls.tsx:766` |
| Reactions | `TOGGLE_REACTION_PICKER`, `SEND_REACTION` | `CallControls/CallControls.tsx:677,704` |
| Raise hand | `TOGGLE_HAND_RAISE` | `CallControls/CallControls.tsx:957` |
| Recording | — | `RecordingButton.tsx:87` |
| Backgrounds | `OPEN_BACKGROUND_PICKER` | `CallControls/CallControls.tsx:581` |
| Minimize / Expand | aria "Minimize call" / "Expand to full screen" | `FullCallView.tsx:755`, `MiniCallView.tsx:606` |
| History row | `view-call-detail` | `routes/CallHistoryScreen/CallCard.tsx:225` |
| Schedule form fields + submit | placeholders; `SUBMIT_SCHEDULE_CALL` | `ScheduleCallModal.tsx:1094-2137` |
| Upcoming call row / actions | `upcoming-call-click`, `JOIN_UPCOMING_CALL`, `upcoming-call-more-options` | `UpcomingCallsList/CallRow.tsx` |
| Call details tabs | — | `routes/CallDetailScreen/` |

Remove-participant asks for confirmation with a native `confirm()` (`ParticipantsSidebar.tsx:603`), so the
step must accept the dialog.

### 4. Existing testids

| Area | data-testid |
|---|---|
| Start | `start-call-button`, `confirm-call-modal`, `confirm-call-button` |
| Join from chat | `join-button`, `switch-call-button`, `waiting-to-join-button`, `request-to-join-button` (+`-stop`) |
| Incoming | `incoming-call-modal` |
| Call window | `call-window`, `participant-count`, `mic-toggle-button`, `camera-toggle-button`, `end-call-button`, `end-call-modal`, `add-participant-button`, `participants-request-count`, `call-notes-button`, `transcription-toggle-button` |
| Participants | `participants-list`, `requested-section`, `raised-hands-section`, `attendees-section`, `invited-section`, `mute-all-button`, `host-controls-button`, `host-control-row-{key}`, `host-control-toggle-{key}` |
| Invite | `invite-to-call-modal`, `search-user-invite`, `invite-button` |
| Calls page | `new-call-button`, `start-instant-call-option`, `schedule-call-option`, `add-meet-notetaker-option`, `call-history-list`, `call-join-button`, `instant-call-modal`, `instant-call-start-button`, `instant-call-cancel-button`, `search-participants-input`, `participant-option` |
| Details dialogs | `post-call-to-channel-modal`, `post-call-to-email-dialog`, `summary-templates-dialog` |

`/calls` renders v1 (`CallHistoryScreen.tsx`) by default and v2 only when localStorage
`xyne:calls-version` = `v2`. The testids are the same in both.

---

## 1. Starting & joining

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-01 | Start call from channel | Own channel with 2 members → `start-call-button` → `confirm-call-button` | `call-window` visible; `participant-count` visible | P0 | Fixture |
| CL-02 | Member sees live call in chat | CL-01, then member opens the channel | "A call is going on" in `virtuoso-item-list`; `join-button` visible | P0 | Fixture |
| CL-03 | Member joins live call | Member clicks `join-button` | Both in `call-window`; `participant-count` = 2 for both | P0 | Fixture |
| CL-04 | Starting when a call is live joins it | Member clicks `start-call-button` while the call is live | Joins the existing call; no second call message in chat | P1 | Fixture |
| CL-05 | Cancel the confirm modal | `start-call-button` → Cancel | Modal closes; no `call-window`; no call message | P2 | Testid |
| CL-06 | Start disabled when alone / not a member | Open a channel with only yourself (or as a non-member) | `start-call-button` disabled | P2 | Fixture |
| CL-07 | Instant call from /calls | sidebar "calls" → `new-call-button` → `start-instant-call-option` → `instant-call-start-button` | `call-window` visible | P1 | Ready |
| CL-08 | Request to join a call you're not invited to | Non-participant clicks `request-to-join-button` | Button becomes `waiting-to-join-button`; host sees `participants-request-count` | P1 | Fixture |
| CL-09 | Host admits a request | CL-08 → host opens participants → Admit | Requester's `call-window` opens; count +1 | P1 | Testid |
| CL-10 | Host declines a request | CL-08 → host → Decline | Requester not admitted; request gone from `requested-section` | P2 | Testid |
| CL-11 | Requester cancels the request | CL-08 → `waiting-to-join-button-stop` | Request removed for the host | P2 | Step |
| CL-12 | Start call from a thread | Open a thread in own channel → `ThreadCallButton` | `call-window` opens; call message tied to the thread | P2 | Testid |
| CL-13 | Join while already in another call | User in call A opens channel B with a live call | `switch-call-button` shown instead of `join-button`; clicking leaves A and joins B | P1 | Fixture |
| CL-14 | Same user joins from two browsers | User in call on browser 1 → joins the same call on browser 2 | Only one session stays (or both shown); `participant-count` doesn't double-count the user | P2 | Fixture |
| CL-15 | Rejoin after page reload | In call → reload page → `join-button` | Back in the same call; count unchanged for the other participant | P1 | Fixture |
| CL-16 | Late joiner sees existing participants | 2 in call → third member joins | Third sees both tiles; count = 3 for everyone | P1 | Fixture |
| CL-17 | Join from history while not invited | Live call in a public channel → member not invited → /calls | `call-join-button` or `request-to-join-button` depending on visibility | P2 | Fixture |

## 2. Ringing (DM / group)

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-20 | DM call rings the partner | Own DM → caller `start-call-button` | Partner sees `incoming-call-modal` | P0 | Fixture |
| CL-21 | Accept incoming call | CL-20 → Accept | Modal closes; partner in `call-window`; count = 2 | P0 | Testid |
| CL-22 | Decline incoming call | CL-20 → Decline | Modal closes; caller stays alone in the call | P0 | Testid |
| CL-23 | Missed call on timeout | CL-20 → nobody answers until the timeout | Modal disappears; missed call shows in Activity (`MissedCallActivity.tsx`) | P1 | Step |
| CL-24 | Caller leaves before answer | CL-20 → caller `end-call-button` | Partner's `incoming-call-modal` disappears | P1 | Ready |
| CL-25 | Group call rings everyone | Group DM with 3 users → start | Both others see `incoming-call-modal` | P1 | Fixture |
| CL-26 | Group: one accepts, one declines | CL-25 → A accepts, B declines | Count = 2; B has no `call-window` | P2 | Testid |
| CL-27 | Mic/camera toggles before answering | CL-20 → toggle mic off → Accept | Partner joins muted | P2 | Testid |
| CL-28 | Ringing tile for the caller | CL-20 before answer | Caller sees `ringing-participant-tile` for the partner | P1 | Ready |
| CL-29 | Busy: partner already in another call | Partner in call X → caller rings partner | Caller sees busy/ring-status; partner gets incoming with switch option | P2 | Fixture |
| CL-29a | Decline then caller re-invites | CL-22 → caller invites partner again via `invite-to-call-modal` | Partner rings again | P2 | Ready |
| CL-29b | Accept on one browser stops ringing on the other | Partner logged in on 2 browsers → accept on one | `incoming-call-modal` disappears on the second browser | P2 | Testid |
| CL-29c | Group: everyone declines | CL-25 → all decline | Caller alone; group chat shows the call ended/missed | P2 | Testid |

## 3. Leaving & ending

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-30 | Last person leaves | Single-person call → `end-call-button` | `call-window` disappears; chat message switches to the call-ended text | P0 | Ready |
| CL-31 | Host just leaves | 2-person call → host `end-call-button` → "Just leave the call" | Host's window closes; the other stays in the call | P1 | Testid |
| CL-32 | Host ends for everyone | 2-person call → host `end-call-button` → "End for everyone" | `call-window` closes in every browser | P0 | Testid |
| CL-33 | Non-host leave has no end-for-all | Non-host clicks `end-call-button` | Leaves directly or the modal has no "End for everyone" | P1 | Testid |
| CL-34 | Join button gone after end | CL-30, then the other member opens the channel | No `join-button`; message shows ended | P1 | Ready |
| CL-35 | Call continues after the starter leaves | 3 in call → starter leaves | Other two stay connected; count = 2 | P1 | Fixture |
| CL-36 | Ended message shows duration/participants | CL-30 with 2 participants | Ended text includes duration and "2 joined" (or `metadata.callEndedText`) | P2 | Ready |
| CL-37 | Close tab ends own participation | Participant closes their page | Others' `participant-count` drops after LiveKit timeout | P2 | Step |
| CL-38 | AFK warning | Stay idle 120s in call | `afk-warning-modal` shows; "Stay" keeps the call; no response → call left after 120s more | P2 | Step (long) |
| CL-39 | Transcript disposition on end | Host ends call with transcription on → `end-call-modal` | `delete-transcript-toggle` / `transcript-disposition-modal` shown and respected | P2 | Ready |

## 4. In-call controls

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-40 | Toggle mic | In call → `mic-toggle-button` ×2 | State flips off/on (aria/icon); other participant sees the muted indicator | P1 | Step |
| CL-41 | Toggle camera | In call → `camera-toggle-button` | Own tile switches between video and avatar | P1 | Step |
| CL-42 | Open participants panel | `add-participant-button` | `participants-list` lists both users under `attendees-section` | P1 | Ready |
| CL-43 | Invite user mid-call | Participants → `add-people-button` → `invite-to-call-modal` → search → `invite-button` | Invitee sees `incoming-call-modal`; listed in `invited-section` | P1 | Ready |
| CL-44 | Minimize and expand | Minimize → expand | Mini view keeps the call; expand returns to full view; still connected | P2 | Testid |
| CL-45 | In-call chat | Open chat → send message | Other participant sees the message | P2 | Testid |
| CL-46 | Raise hand | More options → raise hand | Host sees the user in `raised-hands-section` | P2 | Testid |
| CL-47 | Reaction | Reaction picker → send | Reaction shows for the other participant | P2 | Testid |
| CL-48 | Screen share | Toggle screen share | Other participant sees the shared screen tile | P2 | Testid (fake capture) |
| CL-49 | Notes button opens notes canvas | `call-notes-button` | Notes panel opens | P2 | Ready |
| CL-49a | Notes are shared | Both open notes → one types | Other sees the text live | P2 | Step |
| CL-49b | Whiteboard | Open whiteboard → draw → save | Other participant sees the drawing; saved via `save-whiteboard` | P2 | Testid |
| CL-49c | Transcription toggle | `transcription-toggle-button` | Privacy indicator updates for everyone; `agent-card-transcription-toggle` matches | P2 | Ready |
| CL-49d | Switch mic/camera device | Audio/Video settings → pick another fake device | Selection saved; stream keeps working | P2 | Testid |
| CL-49e | Fullscreen a tile | Open tile fullscreen | `video-tile-fullscreen-modal` shows; close returns to grid | P2 | Step |
| CL-49f | Screen share fullscreen | CL-48 → viewer fullscreens | `screen-share-fullscreen-modal` shows | P2 | Testid |
| CL-49g | Mute state survives minimize | Mute → minimize → expand | Mic still muted | P2 | Testid |
| CL-49h | Navigate app while in call | In call → go to another channel / calls page | Mini call view (`call-window`) stays; still connected | P1 | Ready |
| CL-49i | Floating self view | Camera on, minimize | `floating-self-view` visible | P2 | Testid |

## 5. Host controls

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-50 | Host mutes one participant | Participant menu → Mute {name} | Participant's mic shows muted for both | P1 | Testid |
| CL-51 | Host mutes all | `mute-all-button` | Every non-host muted | P1 | Ready |
| CL-52 | Host removes a participant | Participant menu → Remove → accept `confirm()` | Removed user's `call-window` closes; count −1 | P1 | Testid + Step |
| CL-53 | Non-host has no host controls | Non-host opens participants | No `host-controls-button` / `mute-all-button` | P1 | Ready |
| CL-54 | Block everyone's mic | `host-controls-button` → `host-control-toggle-turnOffAudio` off | Others are muted and can't unmute (`mic-toggle-button` disabled) | P1 | Ready |
| CL-55 | Block everyone's camera | `host-control-toggle-turnOffCamera` off | Others' cameras turn off and can't turn on | P1 | Ready |
| CL-56 | Block screen share | `host-control-toggle-turnOffScreenShare` off | Others can't start screen share | P2 | Ready |
| CL-57 | Lift a restriction | CL-54 → toggle back on | Others can unmute again | P1 | Ready |
| CL-58 | Late joiner inherits restrictions | CL-54 → new member joins | New joiner can't unmute | P2 | Fixture |
| CL-59 | Muted participant can unmute themselves | CL-50 (no restriction) → participant toggles mic | Mic on again | P2 | Testid |
| CL-59a | Removed user can request to rejoin | CL-52 → removed user opens channel | Sees `request-to-join-button` (not direct `join-button`) or is blocked | P2 | Testid |
| CL-59b | Remove the agent | Host → `remove-agent-menu-item` on the agent tile | Agent tile gone; transcription stops | P2 | Ready |

## 6. Scheduled & recurring calls

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-60 | Schedule via form | /calls → `new-call-button` → `schedule-call-option` → title/date/time/invitee → submit | Call shows in the upcoming list for host and invitee | P1 | Testid |
| CL-61 | Scheduled call pill in chat | Schedule via API in own channel | Channel shows the scheduled-call pill | P1 | Fixture |
| CL-62 | Edit scheduled call | API-scheduled call → row menu → edit title | Updated title in the upcoming list for both | P1 | Fixture + Testid |
| CL-63 | Cancel scheduled call | API-scheduled call → row menu → cancel | Removed from the upcoming list for both | P1 | Fixture + Testid |
| CL-64 | Join a scheduled call | API-scheduled call → `JOIN_UPCOMING_CALL` | `call-window` opens; call becomes active | P1 | Fixture + Testid |
| CL-65 | RSVP | Invitee sets accept/decline | Host sees the meeting status | P2 | Fixture |
| CL-66 | Hide call | `POST /:callId/hide` via UI | Call gone from that user's list only | P2 | Fixture |
| CL-67 | Recurring series | Create series via API/form | Next occurrences listed; editing the series updates them | P2 | Fixture |
| CL-68 | Past start time rejected | Schedule with `startsAt` in the past | Validation error; nothing created | P2 | Testid |
| CL-69 | End before start rejected | Form: End earlier than Start | Submit blocked / error shown | P2 | Testid |
| CL-69a | Title required | Form: empty "Name this call" → submit | Submit blocked | P2 | Testid |
| CL-69b | Ring toggle off | Schedule with ring disabled → host starts the call at start time | Invitees don't get `incoming-call-modal` (`ringNotification=DISABLED`) | P1 | Fixture |
| CL-69c | Ring toggle on | Schedule with ring enabled → host starts | Invitees get `incoming-call-modal` | P1 | Fixture |
| CL-69d | Scheduled from channel header | Channel header call menu → schedule | Call created with the channel's members invited | P2 | Testid |
| CL-69e | Invitee removed in edit | Edit scheduled call → remove invitee | Call gone from that invitee's upcoming list | P2 | Fixture |
| CL-69f | Edit one occurrence vs whole series | Recurring series → edit one occurrence | Only that date changes; others keep old values | P2 | Fixture |
| CL-69g | Cancel series | `DELETE /series/:id` via UI | All future occurrences gone for everyone | P2 | Fixture |
| CL-69h | Recurrence options | Daily / weekly (days) / monthly / custom end date | Occurrences match the rule | P2 | Testid |
| CL-69i | Join scheduled call early | Join before `startsAt` | Call starts (or is blocked) per product rule; invitees see it live | P2 | Fixture |
| CL-69j | Non-host can't edit/cancel | Invitee opens row menu | No edit/cancel options | P1 | Fixture |

## 7. Calls page & history

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-70 | Calls page renders | sidebar "calls" | `new-call-button`, `start-instant-call-option`, `schedule-call-option` visible | P0 | Ready (exists: `04_calls-page.spec`) |
| CL-71 | Ended call in history | Run + end a call in own channel → /calls | Call row in `call-history-list` | P1 | Testid |
| CL-72 | Open call details | CL-71 → click row | Details screen shows title/participants | P1 | Testid |
| CL-73 | Join live call from history | Live call → /calls → `call-join-button` | `call-window` opens | P1 | Fixture |
| CL-74 | Search by title | Type the title in the search input | Only the matching call is listed | P2 | Testid |
| CL-75 | Filter by participant | `search-participants-input` → `participant-option` | Calls with that participant listed | P2 | Ready |
| CL-76 | Post call to channel | Details → `post-call-to-channel-modal` | Call summary message in the channel | P2 | Fixture |
| CL-77 | Post call to email | Details → `post-call-to-email-dialog` | Dialog submits; success toast | P2 | Fixture |
| CL-78 | Delete call from history | Row → delete (`DeleteCallModal`) → confirm | Row gone for that user | P2 | Testid |
| CL-79 | Hide call from history | Row → hide | Gone for this user; still there for other participants | P2 | Testid |
| CL-79a | Labels/tags | Details → add label | Label shown on the row; filterable | P2 | Testid |
| CL-79b | v2 calls page | Set localStorage `xyne:calls-version=v2` → /calls | Same testids render; CL-70/71 pass on v2 | P2 | Step |
| CL-79c | Empty history | Fresh catalog user → /calls | Empty state shown; no rows | P2 | Ready |
| CL-79d | Live call indicator in history | Live call → /calls | Row marked live with `call-join-button` | P1 | Fixture |
| CL-79e | Search by #channel | Type `#<channel>` in search | Only calls in that channel | P2 | Testid |
| CL-79f | Calls rail hover card | Hover the calls icon in the sidebar during a live call | `CallsRailHoverCard` lists the live call | P2 | Testid |

## 8. Access & isolation

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-80 | Non-member can't see a private channel call | Live call in a private channel; outsider opens /calls | Call not listed; no join path | P1 | Fixture |
| CL-81 | Cross-workspace isolation | Live call; `user-18` (secondary workspace) | Call not visible or joinable | P2 | Fixture |
| CL-82 | Removed member loses access | Member removed from the channel during a call | Can't rejoin via `join-button` | P2 | Fixture |
| CL-83 | Public channel call visible to non-invited members | Live call in public channel → member who wasn't invited | Sees the call message and can join/request | P1 | Fixture |
| CL-84 | Call details link opened by outsider | Copy details URL → non-participant opens it | Access denied / not found | P1 | Fixture |
| CL-85 | Guest link from another workspace user | `user-18` opens the `/call/<externalId>` link | Lands on lobby / request flow, not directly in the call | P2 | Fixture |

## 9. Links, shortcuts & entry points

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-90 | `/call` from Cmd+K | Cmd+K → `/call` → pick a person | Call starts with that person; they get `incoming-call-modal` | P1 | Step |
| CL-91 | `/call` a channel | Cmd+K → `/call` → pick a channel | Call starts in that channel | P2 | Step |
| CL-92 | Call link preview in chat | Paste a live call's link in another channel | `CallLinkPreview` renders with `join-button` | P1 | Fixture |
| CL-93 | Call link preview after end | Paste link of an ended call | Preview shows ended; no `join-button` | P2 | Fixture |
| CL-94 | Open call link directly | Navigate to `/call/<externalId>` as a member | Joins the call (or request flow) | P2 | Fixture |
| CL-95 | Start call via `CallTriggerModal` | Header call menu → "Start call now" | `call-window` opens | P2 | Testid |
| CL-96 | Start from user profile / mention card | Open a user's profile → call | Rings that user | P2 | Testid |

## 10. Reliability

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-100 | Brief network drop | In call → `context.setOffline(true)` 5s → back online | Reconnects; connection indicator recovers; still in call | P1 | Step |
| CL-101 | Long network drop | Offline > LiveKit timeout | Shows disconnected; others see the user leave; rejoin works | P2 | Step |
| CL-102 | Two calls in parallel in different channels | Two own channels each start a call at once | Each call has its own participants; no cross-over | P1 | Fixture |
| CL-103 | Rapid start/end | Start → end → start again in same channel | Second call is a new call; chat has two call messages | P2 | Fixture |
| CL-104 | Leave and rejoin quickly | Leave → immediately `join-button` | Rejoins the same live call (if others remain) | P2 | Fixture |
| CL-105 | Media permission denied | Browser context without mic/camera permission → start | Call still joins; mic/camera show blocked state | P2 | Step |

## 11. API checks (`tests/01_api`)

Fast, no browser. Use the test-auth session cookie through `apiRequestContext`.

| ID | Title | Request | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-110 | Initiate requires auth | `POST /api/calls/initiate` without session | 401 | P1 | Step |
| CL-111 | Initiate in a channel you're not in | Non-member → initiate with that `channelId` | 403/404 | P1 | Fixture |
| CL-112 | Initiate returns token | Member → initiate | 200 with LiveKit token + call id; call is PENDING | P1 | Fixture |
| CL-113 | Non-host end-for-all | Participant → `POST /:callId/end-for-all` | 403 | P1 | Fixture |
| CL-114 | Non-host mute / remove | `mute-participant`, `remove-participant`, `host-controls` as non-host | 403 | P1 | Fixture |
| CL-115 | Decline a call you're not invited to | `POST /:callId/decline` | 403/404 | P2 | Fixture |
| CL-116 | Schedule validation | `POST /api/calls/schedule` with past `startsAt` / missing title | 400 | P1 | Step |
| CL-117 | Schedule creates SCHEDULED call | Valid body | 200; invitee's `GET` lists it | P1 | Step |
| CL-118 | Update/cancel by non-host | `POST /:callId/update`, `DELETE /:callId` as invitee | 403 | P1 | Fixture |
| CL-119 | Participants read access | `GET /:callId/participants` as outsider | 403/404 | P2 | Fixture |
| CL-120 | Webhook signature | `POST /api/livekit/webhook` with a bad signature | Rejected; no state change | P2 | Step |

## 12. Notifications & activity

| ID | Title | Steps | Expected | Pri | Auto |
|---|---|---|---|---|---|
| CL-130 | Missed call in Activity | CL-23 | Activity shows the missed call from the caller | P1 | Step |
| CL-131 | Missed call opens the conversation | Click the missed call in Activity | Opens the DM/channel | P2 | Step |
| CL-132 | Scheduled call reminder | Schedule a call a few minutes out | Reminder notification before start | P2 | Fixture (time) |
| CL-133 | Call notification preference off | Turn off call notifications in channel prefs → call started | No ring / notification for that user | P2 | Fixture |
| CL-134 | Invite notification | Host invites mid-call (CL-43) | Invitee gets the call notification | P2 | Ready |

## 13. Keep manual

| Area | Why |
|---|---|
| Push / FCM ringing on mobile and desktop | No device in the test stack |
| Recording + playback, download | Needs LiveKit egress + storage |
| Transcript, summary, translation quality | AI output |
| Backgrounds / blur | Visual; fake camera |
| External guest lobby (`/api/call-lobby`) | Needs an unauthenticated guest flow; add as a fixture later |
| Electron PiP, AFK warning (`afk-warning-modal`) | Desktop-only / long timers |

---

## Proposed `calls.cpt` concepts

```
# Starting call in current conversation
* waiting for "[data-testid='start-call-button']" to appear
* clicking on "[data-testid='start-call-button']"
* clicking on selector "[data-testid='confirm-call-button']" with text "Okay" if visible
* waiting up to "60" seconds for "[data-testid='call-window']" to appear

# Joining live call in channel <channelAlias> for user <userAlias>
* Navigating to channel <channelAlias> for user <userAlias>
* waiting for "[data-testid='chat-list-loading']" to disappear
* waiting up to "60" seconds for "[data-testid='join-button']" to appear
* clicking on "[data-testid='join-button']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear

# Accepting incoming call
* waiting up to "60" seconds for "[data-testid='incoming-call-modal']" to appear
* clicking on "[data-track-name='ACCEPT_INCOMING_CALL']"
* waiting for "[data-testid='incoming-call-modal']" to disappear
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
```

## Example scenario (CL-32)

```
## Host ends call for everyone
* Using browser
* Logging in user "user-20" on temp browser "callee-browser-1"
* Ensuring user "user-19" is logged in
* creating private channel "channel-call-end" via API for user "user-19" in project "project-1" with members "user-20"
* Starting call in current conversation
* switching to temp browser "callee-browser-1"
* Joining live call in channel "channel-call-end" for user "user-20"
* Switching to main browser
* clicking on "[data-testid='end-call-button']"
* clicking on "[data-track-name='END_CALL_FOR_EVERYONE']"
* waiting for "[data-testid='call-window']" to disappear
* switching to temp browser "callee-browser-1"
* waiting for "[data-testid='call-window']" to disappear
```

## Suggested order

1. Fix parallel safety (own channel + dedicated users) and the broken steps in `calls.steps.ts`.
2. Add testids for Accept/Decline, End for everyone / Just leave, Admit/Decline, the participant menu.
3. Automate the P0 cases: CL-01–03, CL-20–22, CL-30, CL-32.
4. Add the scheduled-call API fixture step, then automate section 6.
5. New spec folders go into the `calls` module in `scripts/release/modules.ts`.

---

## Automation status (2026-12-23)

**95 of 142 cases automated** in 90 scenarios: `tests/03_e2e/08_calls/01_`–`14_*.spec` and
`tests/01_api/02_calls/01_call-access.spec`. Each scenario's heading starts with its case ID.
Covered inside another scenario: CL-28 (CL-20), CL-34 (CL-30), CL-35 (CL-31), CL-69g (CL-67),
CL-69i (CL-64), CL-79d (CL-73), CL-130 (CL-23), CL-134 (CL-43); CL-68/CL-69 are checked at the API
(CL-116, CL-116c) rather than in the form.

Things learned while automating, which the specs rely on:
- Calls in a regular channel never ring (`isSilentChannelCall`); ringing is DM / group-DM only.
  A scheduled call rings only once its start time has passed.
- Someone outside a channel can't see its calls at all (call ACL); Request to Join is for people
  who join the channel after the call started.
- Chat only treats text as a link when the host has a top-level domain and no port
  (`URL_REGEX` in `packages/transform`), so `localhost:5173` / `dashboard:5173` call links never
  get a preview. The guest form `/external/call/<id>` is recognised on any host.
- A call stays in the small view after joining; notes and transcription controls are in the
  full view. The call chat exists only once an external guest is in the call (`canUseCallChat`).
- `GET /api/calls/:id/participants` has no access check: an outsider gets 200 with an empty list.
- `Dialog` takes `testId`, not `data-testid` (the instant-call modal's testid was being dropped).

### Not automated yet

| Why | Cases |
|---|---|
| Needs a headed debugging run | CL-13 (switch calls via sidebar), CL-29b (second login of the same user), CL-90, CL-91 (`/call` picker in Cmd+K) |
| Needs something the Docker test stack doesn't run | CL-39, CL-59b (transcription agent), CL-45, CL-85 (external guest / lobby), CL-48, CL-49f (screen capture), CL-74, CL-75, CL-79e (search index), CL-77 (email), CL-132 (reminder timing) |
| Needs a product decision on the expected result | CL-14, CL-29, CL-82, CL-84 |
| Not written yet | CL-12, CL-17, CL-27, CL-37, CL-38 (slow), CL-47, CL-49a, CL-49b, CL-49d, CL-49e, CL-49i, CL-59a, CL-69d, CL-69f, CL-69h, CL-76, CL-78, CL-79, CL-79a, CL-79b, CL-79f, CL-95, CL-96, CL-101, CL-102, CL-105, CL-131, CL-133 |
