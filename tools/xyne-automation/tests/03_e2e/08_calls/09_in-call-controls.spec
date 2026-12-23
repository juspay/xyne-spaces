# In-Call Controls E2E Flow
> CL-40 to CL-42, CL-44, CL-46, CL-49, CL-49c, CL-49g and CL-49h in docs/test-plans/calls.md. Each
> scenario makes its own channel and owns its users (user-71 to user-74, user-134 to user-145,
> user-188 and user-189). CL-45 (call chat) is left out: the call chat only exists once an
> external guest is in the call (`canUseCallChat`), which needs the guest lobby flow; teammates
> chat in the call's thread instead. user-186 and user-187 stay reserved for it.
> `aria-pressed` is true on the mic button while muted and on the camera button while it is off.
> A user joins with the mic on and the camera off, in the small call view. Controls can exist in
> both views at once, so checks made after switching views match only the visible one.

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

## CL-41 Participant turns their camera on and off
* Using browser
* Logging in user "user-135" on temp browser "member-browser-3"
* Ensuring user "user-134" is logged in
* creating "private" channel "channel-call-41" via API for user "user-134" in project "project-1" with members "user-135"
* Starting call in current channel
* waiting for "[data-testid='camera-toggle-button'][aria-pressed='true']" to appear
* clicking on "[data-testid='camera-toggle-button']"
* waiting for "[data-testid='camera-toggle-button'][aria-pressed='false']" to appear
* clicking on "[data-testid='camera-toggle-button']"
* waiting for "[data-testid='camera-toggle-button'][aria-pressed='true']" to appear

## CL-44 Participant expands the call to full screen and minimizes it again
* Using browser
* Logging in user "user-137" on temp browser "member-browser-4"
* Ensuring user "user-136" is logged in
* creating "private" channel "channel-call-44" via API for user "user-136" in project "project-1" with members "user-137"
* Starting call in current channel
* clicking on "[aria-label='Expand to full screen']"
* waiting for "[aria-label='Minimize call']" to appear
* clicking on "[aria-label='Minimize call']"
* waiting for "[aria-label='Expand to full screen']" to appear
* verifying "[data-testid='call-window']" is visible

## CL-49g Mute stays on when the call view changes
* Using browser
* Logging in user "user-139" on temp browser "member-browser-5"
* Ensuring user "user-138" is logged in
* creating "private" channel "channel-call-49g" via API for user "user-138" in project "project-1" with members "user-139"
* Starting call in current channel
* Verifying own mic is on
* clicking on "[data-testid='mic-toggle-button']"
* Verifying own mic is muted
* clicking on "[aria-label='Expand to full screen']"
* waiting for "[aria-label='Minimize call']" to appear
* waiting for "[data-testid='mic-toggle-button'][aria-pressed='true']:visible" to appear
* clicking on "[aria-label='Minimize call']"
* waiting for "[aria-label='Expand to full screen']" to appear
* waiting for "[data-testid='mic-toggle-button'][aria-pressed='true']:visible" to appear

## CL-49 Participant opens the call notes
* Using browser
* Logging in user "user-141" on temp browser "member-browser-6"
* Ensuring user "user-140" is logged in
* creating "private" channel "channel-call-49" via API for user "user-140" in project "project-1" with members "user-141"
* Starting call in current channel
* clicking on "[aria-label='Expand to full screen']"
* clicking on "[data-testid='call-notes-button']"
* waiting for "[data-testid='call-notes-button'][aria-pressed='true']" to appear

## CL-49h The call stays connected while the user moves around the app
* Using browser
* Logging in user "user-143" on temp browser "member-browser-7"
* Ensuring user "user-142" is logged in
* creating "private" channel "channel-call-49h" via API for user "user-142" in project "project-1" with members "user-143"
* Starting call in current channel
* navigating via sidebar to "calls"
* verifying "[data-testid='call-window']" is visible
* Verifying participant count is "1"
* navigating via sidebar to "chat"
* verifying "[data-testid='call-window']" is visible

## CL-49c Participant opens the transcription details
* Using browser
* Logging in user "user-145" on temp browser "member-browser-8"
* Ensuring user "user-144" is logged in
* creating "private" channel "channel-call-49c" via API for user "user-144" in project "project-1" with members "user-145"
* Starting call in current channel
* clicking on "[aria-label='Expand to full screen']"
* clicking on "[aria-label='Transcription status']"
* waiting for "[role='dialog'][aria-label='Transcription details']" to appear

## CL-46 A raised hand shows for the host
* Using browser
* Logging in user "user-189" on temp browser "member-browser-10"
* Ensuring user "user-188" is logged in
* creating "private" channel "channel-call-46" via API for user "user-188" in project "project-1" with members "user-189"
* Starting call in current channel
* switching to temp browser "member-browser-10"
* opening stored path "user-188.channels.channel-call-46.url"
* Joining live call in current conversation
* clicking on "[data-testid='expand-call-button']" if visible
* clicking on "[data-testid='call-more-options-button']"
* clicking on "[data-testid='raise-hand-button']"
* Switching to main browser
* Verifying participant count is "2"
* Opening call participants panel
* waiting for "[data-testid='raised-hands-section']" to appear
* verifying stored user "user-189" field "name" is visible in "[data-testid='raised-hands-section']"
