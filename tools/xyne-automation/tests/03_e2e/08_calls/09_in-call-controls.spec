# In-Call Controls E2E Flow
> CL-40 and CL-42 in docs/test-plans/calls.md. Each scenario makes its own channel and owns its
> users (user-71 to user-74). The mic button's `aria-pressed` is true while muted, and a user
> joins with the mic on.

## CL-40 Participant mutes and unmutes their own mic
* Using browser
* Logging in user "user-72" on temp browser "member-browser-1"
* Ensuring user "user-71" is logged in
* creating "private" channel "channel-call-40" via API for user "user-71" in project "project-1" with members "user-72"
* Starting call in current channel
* Verifying own mic is on
* clicking on "[data-testid='mic-toggle-button']"
* Verifying own mic is muted
* clicking on "[data-testid='mic-toggle-button']"
* Verifying own mic is on

## CL-42 Participants panel lists everyone in the call
* Using browser
* Logging in user "user-74" on temp browser "member-browser-2"
* Ensuring user "user-73" is logged in
* creating "private" channel "channel-call-42" via API for user "user-73" in project "project-1" with members "user-74"
* Starting call in current channel
* switching to temp browser "member-browser-2"
* opening stored path "user-73.channels.channel-call-42.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* verifying stored user "user-74" field "name" is visible in "[data-testid='attendees-section']"
* verifying stored user "user-73" field "name" is visible in "[data-testid='attendees-section']"
