# Call Joining E2E Flow
> CL-04, CL-15 and CL-16 in docs/test-plans/calls.md. Each scenario makes its own channel and owns
> its users (user-51 to user-57).
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-04 Starting a call in a channel with a live call joins that call
tags: quarantine
* Using browser
* Logging in user "user-52" on temp browser "member-browser-1"
* Ensuring user "user-51" is logged in
* creating "private" channel "channel-call-04" via API for user "user-51" in project "project-1" with members "user-52"
* Starting call in current channel
* switching to temp browser "member-browser-1"
* opening stored path "user-51.channels.channel-call-04.url"
* Waiting for live call in current conversation
* clicking on "[data-testid='start-call-button']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"

## CL-15 Member rejoins the live call after reloading the page
tags: quarantine
* Using browser
* Logging in user "user-54" on temp browser "member-browser-2"
* Ensuring user "user-53" is logged in
* creating "private" channel "channel-call-15" via API for user "user-53" in project "project-1" with members "user-54"
* Starting call in current channel
* switching to temp browser "member-browser-2"
* opening stored path "user-53.channels.channel-call-15.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* opening stored path "user-53.channels.channel-call-15.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"

## CL-16 A late joiner joins a call that already has two people
tags: quarantine
* Using browser
* Logging in user "user-56" on temp browser "member-browser-3"
* Logging in user "user-57" on temp browser "member-browser-4"
* Ensuring user "user-55" is logged in
* creating "private" channel "channel-call-16" via API for user "user-55" in project "project-1" with members "user-56,user-57"
* Starting call in current channel
* switching to temp browser "member-browser-3"
* opening stored path "user-55.channels.channel-call-16.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* switching to temp browser "member-browser-4"
* opening stored path "user-55.channels.channel-call-16.url"
* Joining live call in current conversation
* Verifying participant count is "3"
* switching to temp browser "member-browser-3"
* Verifying participant count is "3"
* Switching to main browser
* Verifying participant count is "3"
