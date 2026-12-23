# Call Ringing E2E Flow
> CL-07, CL-23 to CL-26, CL-29a, CL-29c, CL-43 and CL-130 in docs/test-plans/calls.md. Each
> scenario owns its users (user-61 to user-70, user-156 to user-167), so no other scenario's call
> can ring them. CL-90/91 (/call from Cmd+K) need the command picker's flow worked out in a headed
> run, so user-168 to user-171 stay reserved for them.
> Calls in a regular channel never ring (`isSilentChannelCall`), so ringing is checked on DM and
> group calls. When a call ends with someone still invited, they get a missed call in Activity.
> On the calls page `new-call-button` is the grid of call options, not a button, so CL-07 clicks
> the instant-call option itself; a typed email plus Enter picks that exact user in its picker.
> CL-29b (answering on one of two browsers stops the other ringing) is left out: a second login
> of the same user never reached the app in the test stack. user-164 and user-165 stay reserved.

## CL-24 Incoming call stops ringing when the caller hangs up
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

## CL-26 In a group call one member accepts and another declines
* Using browser
* Logging in user "user-157" on temp browser "member-browser-3"
* Logging in user "user-158" on temp browser "member-browser-4"
* Ensuring user "user-156" is logged in
* Opening group DM with users "user-157" and "user-158"
* typing "Hello team" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* Starting call in current DM
* switching to temp browser "member-browser-3"
* Accepting incoming call
* switching to temp browser "member-browser-4"
* Declining incoming call
* verifying "[data-testid='call-window']" is not visible
* Switching to main browser
* Verifying participant count is "2"

## CL-29c In a group call everyone declines and the caller stays on
* Using browser
* Logging in user "user-160" on temp browser "member-browser-5"
* Logging in user "user-161" on temp browser "member-browser-6"
* Ensuring user "user-159" is logged in
* Opening group DM with users "user-160" and "user-161"
* typing "Hello team" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* Starting call in current DM
* switching to temp browser "member-browser-5"
* Declining incoming call
* switching to temp browser "member-browser-6"
* Declining incoming call
* Switching to main browser
* verifying "[data-testid='call-window']" is visible
* Verifying participant count is "1"

## CL-29a Caller invites again after a decline and the partner joins
* Using browser
* Logging in user "user-163" on temp browser "partner-browser-4"
* Ensuring user "user-162" is logged in
* creating dm "dm-call-29a" via API for user "user-162" with user "user-163"
* opening stored path "user-162.dms.dm-call-29a.url"
* Starting call in current DM
* switching to temp browser "partner-browser-4"
* Declining incoming call
* Switching to main browser
* Opening call participants panel
* clicking on "[data-testid='add-people-button']"
* waiting for "[data-testid='invite-to-call-modal']" to appear
* typing stored user "user-163" field "email" in "[data-testid='invite-to-call-modal'] [data-testid='user-search-input']"
* clicking on stored user "user-163" field "name" in "[data-testid='user-search-results']"
* clicking on "[data-testid='invite-button']"
* switching to temp browser "partner-browser-4"
* Accepting incoming call
* Verifying participant count is "2"

## CL-23 A call the partner never answered shows in their Activity as missed
* Using browser
* Logging in user "user-167" on temp browser "partner-browser-7"
* Ensuring user "user-166" is logged in
* creating dm "dm-call-23" via API for user "user-166" with user "user-167"
* opening stored path "user-166.dms.dm-call-23.url"
* Starting call in current DM
* switching to temp browser "partner-browser-7"
* waiting up to "60" seconds for "[data-testid='incoming-call-modal']" to appear
* Switching to main browser
* Leaving call as the only participant
* switching to temp browser "partner-browser-7"
* waiting for "[data-testid='incoming-call-modal']" to disappear
* navigating via sidebar to "activity"
* waiting for text "You missed" to appear in "body"
