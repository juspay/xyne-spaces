# Call Ringing E2E Flow
> CL-07, CL-24, CL-25 and CL-43 in docs/test-plans/calls.md. Each scenario owns its users
> (user-61 to user-70), so no other scenario's call can ring them.
> Calls in a regular channel never ring (`isSilentChannelCall`), so ringing is checked on DM and
> group calls. On the calls page `new-call-button` is the grid of call options, not a button, so
> the scenario clicks the instant-call option itself. A typed email plus Enter picks that exact user
> in the instant-call picker; the fuzzy list only ranks people by name.
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-24 Incoming call stops ringing when the caller hangs up
tags: quarantine
* Using browser
* Logging in user "user-62" on temp browser "partner-browser-1"
* Ensuring user "user-61" is logged in
* creating dm "dm-call-24" via API for user "user-61" with user "user-62"
* opening stored path "user-61.dms.dm-call-24.url"
* Starting call in current DM
* switching to temp browser "partner-browser-1"
* waiting up to "60" seconds for "[data-testid='incoming-call-modal']" to appear
* Switching to main browser
* Leaving call as the only participant
* switching to temp browser "partner-browser-1"
* waiting for "[data-testid='incoming-call-modal']" to disappear

## CL-25 A group call rings every member
tags: quarantine
* Using browser
* Logging in user "user-64" on temp browser "member-browser-1"
* Logging in user "user-65" on temp browser "member-browser-2"
* Ensuring user "user-63" is logged in
* Opening group DM with users "user-64" and "user-65"
* typing "Hello team" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* Starting call in current DM
* switching to temp browser "member-browser-1"
* waiting up to "60" seconds for "[data-testid='incoming-call-modal']" to appear
* switching to temp browser "member-browser-2"
* waiting up to "60" seconds for "[data-testid='incoming-call-modal']" to appear

## CL-43 Inviting someone mid-call rings them
tags: quarantine
* Using browser
* Logging in user "user-67" on temp browser "partner-browser-2"
* Logging in user "user-68" on temp browser "invitee-browser-1"
* Ensuring user "user-66" is logged in
* creating dm "dm-call-43" via API for user "user-66" with user "user-67"
* opening stored path "user-66.dms.dm-call-43.url"
* Starting call in current DM
* switching to temp browser "partner-browser-2"
* Accepting incoming call
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* clicking on "[data-testid='add-people-button']"
* waiting for "[data-testid='invite-to-call-modal']" to appear
* typing stored user "user-68" field "email" in "[data-testid='invite-to-call-modal'] [data-testid='user-search-input']"
* clicking on stored user "user-68" field "name" in "[data-testid='user-search-results']"
* clicking on "[data-testid='invite-button']"
* switching to temp browser "invitee-browser-1"
* Accepting incoming call
* Verifying participant count is "3"

## CL-07 Instant call from the calls page rings the chosen person
tags: quarantine
* Using browser
* Logging in user "user-70" on temp browser "partner-browser-3"
* Ensuring user "user-69" is logged in
* navigating via sidebar to "calls"
* clicking on "[data-testid='start-instant-call-option']"
* waiting for "[data-testid='instant-call-modal']" to appear
* typing stored user "user-70" field "email" in "[data-testid='search-participants-input']"
* pressing "Enter"
* verifying stored user "user-70" field "name" is visible in "[data-testid='instant-call-modal']"
* clicking on "[data-testid='instant-call-start-button']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "partner-browser-3"
* Accepting incoming call
* Verifying participant count is "2"
