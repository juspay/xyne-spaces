# Scheduled Calls E2E Flow
> CL-61, CL-64, CL-69b, CL-69c and the invitee side of CL-117 in docs/test-plans/calls.md.
> Each scenario makes its own channel and owns its users (user-41 to user-50), and schedules its
> call through POST /api/calls/schedule, so no scenario depends on the schedule form.
> The call starts 10 minutes out, so it lands in the calls page's default "today" list (a run in
> the 10 minutes before midnight would put it under tomorrow).
> A scheduled call rings only once its start time has passed, and never in a regular channel
> (`isSilentChannelCall`), so the ringing scenarios schedule a group call 1 minute out and wait.
> Once its start time passes the call leaves the upcoming list, so the host joins from the pill.
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-61 Scheduled call shows as a pill in the channel
* Using browser
* Logging in user "user-42" on temp browser "invitee-browser-1"
* Ensuring user "user-41" is logged in
* creating "private" channel "channel-call-61" via API for user "user-41" in project "project-1" with members "user-42"
* creating scheduled call "call-61" via API for user "user-41" in channel "channel-call-61" with invitees "user-42" starting in "10" minutes
* switching to temp browser "invitee-browser-1"
* opening stored path "user-41.channels.channel-call-61.url"
* waiting for "[data-testid='chat-list-loading']" to disappear
* verifying "user:user-41.calls.call-61.title" is visible in "[data-testid='virtuoso-item-list']"

## CL-117 Invitee sees the scheduled call in their upcoming list
* Using browser
* Logging in user "user-44" on temp browser "invitee-browser-2"
* Ensuring user "user-43" is logged in
* creating "private" channel "channel-call-117" via API for user "user-43" in project "project-1" with members "user-44"
* creating scheduled call "call-117" via API for user "user-43" in channel "channel-call-117" with invitees "user-44" starting in "10" minutes
* switching to temp browser "invitee-browser-2"
* navigating via sidebar to "calls"
* verifying "user:user-43.calls.call-117.title" is visible in "[data-track-name='upcoming-call-click']"

## CL-64 Host joins the scheduled call from the upcoming list
tags: quarantine
* Using browser
* Logging in user "user-46" on temp browser "invitee-browser-3"
* Ensuring user "user-45" is logged in
* creating "private" channel "channel-call-64" via API for user "user-45" in project "project-1" with members "user-46"
* creating scheduled call "call-64" via API for user "user-45" in channel "channel-call-64" with invitees "user-46" starting in "10" minutes
* navigating via sidebar to "calls"
* verifying "user:user-45.calls.call-64.title" is visible in "[data-track-name='upcoming-call-click']"
* clicking on "[data-track-name='JOIN_UPCOMING_CALL']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* Verifying participant count is "1"

## CL-69c A scheduled group call rings its invitees once it starts
tags: quarantine
* Using browser
* Logging in user "user-48" on temp browser "invitee-browser-4"
* Ensuring user "user-47" is logged in
* creating scheduled group call "call-69c" via API for user "user-47" with invitees "user-48" starting in "1" minutes
* waiting until call "call-69c" of user "user-47" has started
* opening stored path "user-47.calls.call-69c.conversationUrl"
* waiting for "[data-testid='chat-list-loading']" to disappear
* clicking on "[data-track-name='JOIN_CALL_FROM_CHANNEL_PILL']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "invitee-browser-4"
* Accepting incoming call
* Verifying participant count is "2"

## CL-69b A scheduled group call with ringing off does not ring its invitees
tags: quarantine
* Using browser
* Logging in user "user-50" on temp browser "invitee-browser-5"
* Ensuring user "user-49" is logged in
* creating scheduled group call "call-69b" via API for user "user-49" with invitees "user-50" starting in "1" minutes without ringing
* waiting until call "call-69b" of user "user-49" has started
* opening stored path "user-49.calls.call-69b.conversationUrl"
* waiting for "[data-testid='chat-list-loading']" to disappear
* clicking on "[data-track-name='JOIN_CALL_FROM_CHANNEL_PILL']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "invitee-browser-5"
* opening stored path "user-49.calls.call-69b.conversationUrl"
* Waiting for live call in current conversation
* verifying "[data-testid='incoming-call-modal']" is not visible
