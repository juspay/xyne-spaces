# Call Joining E2E Flow
> CL-04, CL-15, CL-16, CL-100, CL-103 and CL-104 in docs/test-plans/calls.md. Each scenario makes
> its own channel and owns its users (user-51 to user-57, user-128 to user-133).

## CL-04 Starting a call in a channel with a live call joins that call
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

## CL-103 Starting a new call right after the last one ended
* Using browser
* Logging in user "user-129" on temp browser "member-browser-5"
* Ensuring user "user-128" is logged in
* creating "private" channel "channel-call-103" via API for user "user-128" in project "project-1" with members "user-129"
* Starting call in current channel
* Leaving call as the only participant
* waiting for text "started a call" to appear in "[data-testid='virtuoso-item-list']"
* Starting call in current channel
* Verifying participant count is "1"
* verifying text "A call is going on" is visible in "[data-testid='virtuoso-item-list']"

## CL-104 Member leaves and rejoins straight away
* Using browser
* Logging in user "user-131" on temp browser "member-browser-6"
* Ensuring user "user-130" is logged in
* creating "private" channel "channel-call-104" via API for user "user-130" in project "project-1" with members "user-131"
* Starting call in current channel
* switching to temp browser "member-browser-6"
* opening stored path "user-130.channels.channel-call-104.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* Leaving call as a participant
* Joining live call in current conversation
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"

## CL-100 Member stays in the call through a short network drop
* Using browser
* Logging in user "user-133" on temp browser "member-browser-7"
* Ensuring user "user-132" is logged in
* creating "private" channel "channel-call-100" via API for user "user-132" in project "project-1" with members "user-133"
* Starting call in current channel
* switching to temp browser "member-browser-7"
* opening stored path "user-132.channels.channel-call-100.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* going offline for "5" seconds
* verifying "[data-testid='call-window']" is visible
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"
