# DM Calls E2E Flow
> CL-20 to CL-22 in docs/test-plans/calls.md. Each scenario makes its own DM between its own
> users (user-25 to user-30), so no other scenario's call can ring them.
> A DM call skips the confirm modal and rings the partner wherever they are in the app.
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-20 DM call rings the partner
tags: quarantine
* Using browser
* Logging in user "user-26" on temp browser "partner-browser-1"
* Ensuring user "user-25" is logged in
* creating dm "dm-call-20" via API for user "user-25" with user "user-26"
* opening stored path "user-25.dms.dm-call-20.url"
* Starting call in current DM
* verifying "[data-testid='ringing-participant-tile']" is visible
* switching to temp browser "partner-browser-1"
* waiting up to "60" seconds for "[data-testid='incoming-call-modal']" to appear

## CL-21 Partner accepts the incoming DM call
tags: quarantine
* Using browser
* Logging in user "user-28" on temp browser "partner-browser-2"
* Ensuring user "user-27" is logged in
* creating dm "dm-call-21" via API for user "user-27" with user "user-28"
* opening stored path "user-27.dms.dm-call-21.url"
* Starting call in current DM
* switching to temp browser "partner-browser-2"
* Accepting incoming call
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"

## CL-22 Partner declines the incoming DM call
tags: quarantine
* Using browser
* Logging in user "user-30" on temp browser "partner-browser-3"
* Ensuring user "user-29" is logged in
* creating dm "dm-call-22" via API for user "user-29" with user "user-30"
* opening stored path "user-29.dms.dm-call-22.url"
* Starting call in current DM
* switching to temp browser "partner-browser-3"
* Declining incoming call
* verifying "[data-testid='call-window']" is not visible
* Switching to main browser
* verifying "[data-testid='call-window']" is visible
* Verifying participant count is "1"
