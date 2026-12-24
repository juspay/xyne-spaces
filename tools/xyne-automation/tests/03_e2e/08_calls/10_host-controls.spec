# Host Controls E2E Flow
> CL-51, CL-53, CL-54, CL-55 and CL-57 in docs/test-plans/calls.md. Each scenario makes its own
> channel and owns its users (user-75 to user-84). The host is whoever started the call.
> Host control switches read "Let everyone…": on means allowed, so clicking one blocks it.
> A blocked mic or camera button is disabled for everyone but the host.
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-51 Host mutes everyone
tags: quarantine
* Using browser
* Logging in user "user-76" on temp browser "member-browser-1"
* Ensuring user "user-75" is logged in
* creating "private" channel "channel-call-51" via API for user "user-75" in project "project-1" with members "user-76"
* Starting call in current channel
* switching to temp browser "member-browser-1"
* opening stored path "user-75.channels.channel-call-51.url"
* Joining live call in current conversation
* Verifying own mic is on
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* clicking on "[data-testid='mute-all-button']"
* switching to temp browser "member-browser-1"
* Verifying own mic is muted

## CL-53 A participant who is not the host has no host controls
tags: quarantine
* Using browser
* Logging in user "user-78" on temp browser "member-browser-2"
* Ensuring user "user-77" is logged in
* creating "private" channel "channel-call-53" via API for user "user-77" in project "project-1" with members "user-78"
* Starting call in current channel
* switching to temp browser "member-browser-2"
* opening stored path "user-77.channels.channel-call-53.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* Opening call participants panel
* verifying stored user "user-77" field "name" is visible in "[data-testid='attendees-section']"
* verifying "[data-testid='host-controls-button']" is not visible
* verifying "[data-testid='mute-all-button']" is not visible

## CL-54 Host blocks everyone's mic
tags: quarantine
* Using browser
* Logging in user "user-80" on temp browser "member-browser-3"
* Ensuring user "user-79" is logged in
* creating "private" channel "channel-call-54" via API for user "user-79" in project "project-1" with members "user-80"
* Starting call in current channel
* switching to temp browser "member-browser-3"
* opening stored path "user-79.channels.channel-call-54.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening host controls
* clicking on "[data-testid='host-control-toggle-turnOffAudio']"
* switching to temp browser "member-browser-3"
* waiting for "[data-testid='mic-toggle-button'][disabled]" to appear
* Verifying own mic is muted

## CL-57 Host lifts the mic block
tags: quarantine
* Using browser
* Logging in user "user-82" on temp browser "member-browser-4"
* Ensuring user "user-81" is logged in
* creating "private" channel "channel-call-57" via API for user "user-81" in project "project-1" with members "user-82"
* Starting call in current channel
* switching to temp browser "member-browser-4"
* opening stored path "user-81.channels.channel-call-57.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening host controls
* clicking on "[data-testid='host-control-toggle-turnOffAudio']"
* switching to temp browser "member-browser-4"
* waiting for "[data-testid='mic-toggle-button'][disabled]" to appear
* Switching to main browser
* clicking on "[data-testid='host-control-toggle-turnOffAudio']"
* switching to temp browser "member-browser-4"
* waiting for "[data-testid='mic-toggle-button']:not([disabled])" to appear
* clicking on "[data-testid='mic-toggle-button']"
* Verifying own mic is on

## CL-55 Host blocks everyone's camera
tags: quarantine
* Using browser
* Logging in user "user-84" on temp browser "member-browser-5"
* Ensuring user "user-83" is logged in
* creating "private" channel "channel-call-55" via API for user "user-83" in project "project-1" with members "user-84"
* Starting call in current channel
* switching to temp browser "member-browser-5"
* opening stored path "user-83.channels.channel-call-55.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening host controls
* clicking on "[data-testid='host-control-toggle-turnOffCamera']"
* switching to temp browser "member-browser-5"
* waiting for "[data-testid='camera-toggle-button'][disabled]" to appear
