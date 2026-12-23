# Call History E2E Flow
> CL-71 to CL-73, CL-79c and CL-79d in docs/test-plans/calls.md. Each scenario makes its own
> channel and owns its users (user-92 to user-96, user-190 and user-191).
> A live call shows as "Ongoing" on the calls page, with a Join Now button
> (`call-join-button`) for anyone who has a participant row and isn't in it on this device.

## CL-73 Member joins a live call from the calls page
* Using browser
* Logging in user "user-93" on temp browser "member-browser-1"
* Ensuring user "user-92" is logged in
* creating "private" channel "channel-call-73" via API for user "user-92" in project "project-1" with members "user-93"
* Starting call in current channel
* switching to temp browser "member-browser-1"
* navigating via sidebar to "calls"
* waiting up to "60" seconds for "[data-testid='call-join-button']" to appear
* verifying "Ongoing" is visible in "[data-testid='call-history-list']"
* clicking on "[data-testid='call-join-button']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"

## CL-79c A user with no calls sees the empty state
* Using browser
* Ensuring user "user-94" is logged in
* navigating via sidebar to "calls"
* verifying text "No Calls Yet" is visible in "body"

## CL-71 An ended call shows in the history
* Using browser
* Logging in user "user-96" on temp browser "member-browser-2"
* Ensuring user "user-95" is logged in
* creating "private" channel "channel-call-71" via API for user "user-95" in project "project-1" with members "user-96"
* Starting call in current channel
* switching to temp browser "member-browser-2"
* opening stored path "user-95.channels.channel-call-71.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Ending call for everyone
* navigating via sidebar to "calls"
* waiting for "[data-testid='call-history-list']" to appear
* verifying "user:user-95.channels.channel-call-71.name" is visible in "[data-testid='call-history-list']"

## CL-72 Opening an ended call from the history shows its details
* Using browser
* Logging in user "user-191" on temp browser "member-browser-3"
* Ensuring user "user-190" is logged in
* creating "private" channel "channel-call-72" via API for user "user-190" in project "project-1" with members "user-191"
* Starting call in current channel
* switching to temp browser "member-browser-3"
* opening stored path "user-190.channels.channel-call-72.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Ending call for everyone
* navigating via sidebar to "calls"
* waiting for "[data-testid='call-history-item']" to appear
* clicking on "[data-testid='call-history-item']"
* verifying user is redirected to "/detail/*"
