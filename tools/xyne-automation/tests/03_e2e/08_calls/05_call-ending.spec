# Call Ending E2E Flow
> CL-30, CL-31, CL-32 and CL-33 in docs/test-plans/calls.md. Each scenario makes its own channel
> and owns its users (user-37 to user-40, user-85 to user-88).
> A host alone in the call gets the transcript choice before leaving when transcription is off;
> a host with others gets "End for everyone" / "Just leave the call".
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-30 Last person leaving ends the call
tags: quarantine
* Using browser
* Logging in user "user-38" on temp browser "member-browser-1"
* Ensuring user "user-37" is logged in
* creating "private" channel "channel-call-30" via API for user "user-37" in project "project-1" with members "user-38"
* Starting call in current channel
* Leaving call as the only participant
* switching to temp browser "member-browser-1"
* opening stored path "user-37.channels.channel-call-30.url"
* waiting for "[data-testid='chat-list-loading']" to disappear
* waiting for text "started a call" to appear in "[data-testid='virtuoso-item-list']"
* verifying text containing "A call is going on" is not visible in "[data-testid='virtuoso-item-list']"
* verifying "[data-testid='join-button']" is not visible

## CL-32 Host ends the call for everyone
tags: quarantine
* Using browser
* Logging in user "user-40" on temp browser "member-browser-2"
* Ensuring user "user-39" is logged in
* creating "private" channel "channel-call-32" via API for user "user-39" in project "project-1" with members "user-40"
* Starting call in current channel
* switching to temp browser "member-browser-2"
* opening stored path "user-39.channels.channel-call-32.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Ending call for everyone
* switching to temp browser "member-browser-2"
* waiting for "[data-testid='call-window']" to disappear

## CL-31 Host leaves without ending the call for the others
tags: quarantine
* Using browser
* Logging in user "user-86" on temp browser "member-browser-3"
* Ensuring user "user-85" is logged in
* creating "private" channel "channel-call-31" via API for user "user-85" in project "project-1" with members "user-86"
* Starting call in current channel
* switching to temp browser "member-browser-3"
* opening stored path "user-85.channels.channel-call-31.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Leaving call as the host without ending it
* switching to temp browser "member-browser-3"
* verifying "[data-testid='call-window']" is visible
* Verifying participant count is "1"

## CL-33 A participant who is not the host leaves without the end-call choice
tags: quarantine
* Using browser
* Logging in user "user-88" on temp browser "member-browser-4"
* Ensuring user "user-87" is logged in
* creating "private" channel "channel-call-33" via API for user "user-87" in project "project-1" with members "user-88"
* Starting call in current channel
* switching to temp browser "member-browser-4"
* opening stored path "user-87.channels.channel-call-33.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* Leaving call as a participant
* verifying "[data-testid='end-call-modal']" is not visible
* Switching to main browser
* Verifying participant count is "1"
