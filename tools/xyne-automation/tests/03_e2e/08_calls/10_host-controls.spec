# Host Controls E2E Flow
> CL-50 to CL-59 in docs/test-plans/calls.md. Each scenario makes its own channel and owns its
> users (user-75 to user-84, user-146 to user-155). The host is whoever started the call.
> A participant's own actions sit behind "More actions for <name>" in the participants panel;
> removing someone asks for a native confirm().
> Host control switches read "Let everyone…": on means allowed, so clicking one blocks it.
> A blocked mic or camera button is disabled for everyone but the host.

## CL-51 Host mutes everyone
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

## CL-56 Host blocks everyone's screen share
* Using browser
* Logging in user "user-147" on temp browser "member-browser-6"
* Ensuring user "user-146" is logged in
* creating "private" channel "channel-call-56" via API for user "user-146" in project "project-1" with members "user-147"
* Starting call in current channel
* switching to temp browser "member-browser-6"
* opening stored path "user-146.channels.channel-call-56.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening host controls
* clicking on "[data-testid='host-control-toggle-turnOffScreenShare']"
* switching to temp browser "member-browser-6"
* clicking on "[aria-label='Expand to full screen']" if visible
* waiting for "[data-track-name='TOGGLE_SCREEN_SHARE'][disabled]" to appear

## CL-58 Someone joining after the host blocked mics joins muted and blocked
* Using browser
* Logging in user "user-149" on temp browser "member-browser-7"
* Ensuring user "user-148" is logged in
* creating "private" channel "channel-call-58" via API for user "user-148" in project "project-1" with members "user-149"
* Starting call in current channel
* Opening host controls
* clicking on "[data-testid='host-control-toggle-turnOffAudio']"
* switching to temp browser "member-browser-7"
* opening stored path "user-148.channels.channel-call-58.url"
* Joining live call in current conversation
* waiting for "[data-testid='mic-toggle-button'][disabled]" to appear
* Verifying own mic is muted

## CL-50 Host mutes one participant
* Using browser
* Logging in user "user-151" on temp browser "member-browser-8"
* Ensuring user "user-150" is logged in
* creating "private" channel "channel-call-50" via API for user "user-150" in project "project-1" with members "user-151"
* Starting call in current channel
* switching to temp browser "member-browser-8"
* opening stored path "user-150.channels.channel-call-50.url"
* Joining live call in current conversation
* Verifying own mic is on
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* clicking on "[aria-label='More actions for {}']" filled with "user:user-151.name"
* clicking on "[role='menuitem']:has-text('Mute {}')" filled with "user:user-151.name"
* switching to temp browser "member-browser-8"
* Verifying own mic is muted

## CL-59 A participant the host muted can unmute themselves
* Using browser
* Logging in user "user-153" on temp browser "member-browser-9"
* Ensuring user "user-152" is logged in
* creating "private" channel "channel-call-59" via API for user "user-152" in project "project-1" with members "user-153"
* Starting call in current channel
* switching to temp browser "member-browser-9"
* opening stored path "user-152.channels.channel-call-59.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* clicking on "[aria-label='More actions for {}']" filled with "user:user-153.name"
* clicking on "[role='menuitem']:has-text('Mute {}')" filled with "user:user-153.name"
* switching to temp browser "member-browser-9"
* Verifying own mic is muted
* clicking on "[data-testid='mic-toggle-button']"
* Verifying own mic is on

## CL-52 Host removes a participant from the call
* Using browser
* Logging in user "user-155" on temp browser "member-browser-10"
* Ensuring user "user-154" is logged in
* creating "private" channel "channel-call-52" via API for user "user-154" in project "project-1" with members "user-155"
* Starting call in current channel
* switching to temp browser "member-browser-10"
* opening stored path "user-154.channels.channel-call-52.url"
* Joining live call in current conversation
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* clicking on "[aria-label='More actions for {}']" filled with "user:user-155.name"
* accepting the next browser dialog
* clicking on "[role='menuitem']:has-text('Remove from call')"
* switching to temp browser "member-browser-10"
* waiting up to "60" seconds for "[data-testid='call-window']" to disappear
* Switching to main browser
* Verifying participant count is "1"
