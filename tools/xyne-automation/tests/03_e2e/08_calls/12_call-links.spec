# Call Links E2E Flow
> CL-81, CL-92, CL-93 and CL-94 in docs/test-plans/calls.md. Each scenario makes its own channel
> and owns its users (user-97 to user-104; user-103 belongs to the secondary test workspace).
> The host starts the call through the API and joins it by opening its link (/call/<externalId>),
> which joins anyone in the workspace straight away. A message holding the guest link
> (/external/call/<externalId>) gets a call preview card.

## CL-94 Opening a call link joins the call
* Using browser
* Logging in user "user-98" on temp browser "member-browser-1"
* Ensuring user "user-97" is logged in
* creating "private" channel "channel-call-94" via API for user "user-97" in project "project-1" with members "user-98"
* starting call "call-94" via API for user "user-97" in channel "channel-call-94"
* opening stored path "user-97.calls.call-94.url"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "member-browser-1"
* opening stored path "user-97.channels.channel-call-94.url"
* Joining live call in current conversation
* Verifying participant count is "2"

## CL-92 A call link in chat shows a live preview with Join
* Using browser
* Logging in user "user-100" on temp browser "member-browser-2"
* Ensuring user "user-99" is logged in
* creating "private" channel "channel-call-92" via API for user "user-99" in project "project-1" with members "user-100"
* starting call "call-92" via API for user "user-99" in channel "channel-call-92"
* opening stored path "user-99.calls.call-92.url"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "member-browser-2"
* opening stored path "user-99.channels.channel-call-92.url"
* waiting for "[data-testid='chat-list-loading']" to disappear
* typing "user:user-99.calls.call-92.guestUrl" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* waiting up to "60" seconds for "[aria-label^='Call preview:']" to appear
* verifying "[aria-label^='Call preview:'] [data-testid='join-button']" is visible

## CL-93 A call link preview drops Join once the call ends
* Using browser
* Logging in user "user-102" on temp browser "member-browser-3"
* Ensuring user "user-101" is logged in
* creating "private" channel "channel-call-93" via API for user "user-101" in project "project-1" with members "user-102"
* starting call "call-93" via API for user "user-101" in channel "channel-call-93"
* opening stored path "user-101.calls.call-93.url"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "member-browser-3"
* opening stored path "user-101.channels.channel-call-93.url"
* waiting for "[data-testid='chat-list-loading']" to disappear
* typing "user:user-101.calls.call-93.guestUrl" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* waiting up to "60" seconds for "[aria-label^='Call preview:'] [data-testid='join-button']" to appear
* Switching to main browser
* Leaving call as the only participant
* switching to temp browser "member-browser-3"
* waiting up to "60" seconds for "[aria-label^='Call preview:'] [data-testid='join-button']" to disappear
* verifying "[aria-label^='Open call']" is visible

## CL-81 A user from another workspace can't join through the call link
* Using browser
* Logging in user "user-103" on temp browser "outsider-browser-1"
* Ensuring user "user-104" is logged in
* creating "private" channel "channel-call-81" via API for user "user-104" in project "project-1" with members ""
* starting call "call-81" via API for user "user-104" in channel "channel-call-81"
* opening stored path "user-104.calls.call-81.url"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "outsider-browser-1"
* opening stored path "user-104.calls.call-81.url"
* verifying text "Failed to join call" is visible in "body"
* verifying "[data-testid='call-window']" is not visible
