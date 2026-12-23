# Call Access E2E Flow
> CL-06, CL-08 to CL-11, CL-80 and CL-83 in docs/test-plans/calls.md. Each scenario makes its own
> channel and owns its users (user-105 to user-123).
> Everyone in a channel when its call starts gets a participant row and a Join button. Someone
> who joins the channel after the call started gets Request to Join instead, and anyone already
> in the call can admit or decline them from the participants panel. A non-member can't see the
> call at all (the call ACL), so in these scenarios the outsider joins the public channel first.

## CL-06 Start call is disabled for the only member of a channel
* Using browser
* Ensuring user "user-105" is logged in
* creating "private" channel "channel-call-06" via API for user "user-105" in project "project-1" with members ""
* waiting for "[data-testid='chat-list-loading']" to disappear
* waiting for "[data-testid='start-call-button']:disabled" to appear

## CL-83 Someone who joins a public channel during a call sees it and can ask to join
* Using browser
* Logging in user "user-107" on temp browser "member-browser-1"
* Logging in user "user-108" on temp browser "outsider-browser-1"
* Ensuring user "user-106" is logged in
* creating "public" channel "channel-call-83" via API for user "user-106" in project "project-1" with members "user-107"
* starting call "call-83" via API for user "user-106" in channel "channel-call-83"
* making call "call-83" of user "user-106" live through the test fixture
* switching to temp browser "outsider-browser-1"
* opening stored path "user-106.channels.channel-call-83.url"
* clicking on "[data-track-name='JOIN_CHANNEL_BUTTON_CLICK']"
* waiting for "[data-testid='message-input']" to appear
* waiting for "[data-testid='chat-list-loading']" to disappear
* waiting up to "60" seconds for "[data-testid='request-to-join-button']" to appear
* verifying text "A call is going on" is visible in "[data-testid='virtuoso-item-list']"

## CL-08 Asking to join shows the request to the host
* Using browser
* Logging in user "user-110" on temp browser "member-browser-2"
* Logging in user "user-111" on temp browser "outsider-browser-2"
* Ensuring user "user-109" is logged in
* creating "public" channel "channel-call-08" via API for user "user-109" in project "project-1" with members "user-110"
* Starting call in current channel
* switching to temp browser "outsider-browser-2"
* opening stored path "user-109.channels.channel-call-08.url"
* clicking on "[data-track-name='JOIN_CHANNEL_BUTTON_CLICK']"
* waiting for "[data-testid='message-input']" to appear
* waiting up to "60" seconds for "[data-testid='request-to-join-button']" to appear
* clicking on "[data-testid='request-to-join-button']"
* waiting for "[data-testid='waiting-to-join-button']" to appear
* Switching to main browser
* waiting up to "60" seconds for "[data-testid='participants-request-count']" to appear

## CL-09 Host admits a request to join
* Using browser
* Logging in user "user-113" on temp browser "member-browser-3"
* Logging in user "user-114" on temp browser "outsider-browser-3"
* Ensuring user "user-112" is logged in
* creating "public" channel "channel-call-09" via API for user "user-112" in project "project-1" with members "user-113"
* Starting call in current channel
* switching to temp browser "outsider-browser-3"
* opening stored path "user-112.channels.channel-call-09.url"
* clicking on "[data-track-name='JOIN_CHANNEL_BUTTON_CLICK']"
* waiting for "[data-testid='message-input']" to appear
* waiting up to "60" seconds for "[data-testid='request-to-join-button']" to appear
* clicking on "[data-testid='request-to-join-button']"
* Switching to main browser
* waiting up to "60" seconds for "[data-testid='participants-request-count']" to appear
* Opening call participants panel
* clicking on "[data-testid='requested-section'] [title='Admit']"
* switching to temp browser "outsider-browser-3"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* Verifying participant count is "2"

## CL-10 Host declines a request to join
* Using browser
* Logging in user "user-116" on temp browser "member-browser-4"
* Logging in user "user-117" on temp browser "outsider-browser-4"
* Ensuring user "user-115" is logged in
* creating "public" channel "channel-call-10" via API for user "user-115" in project "project-1" with members "user-116"
* Starting call in current channel
* switching to temp browser "outsider-browser-4"
* opening stored path "user-115.channels.channel-call-10.url"
* clicking on "[data-track-name='JOIN_CHANNEL_BUTTON_CLICK']"
* waiting for "[data-testid='message-input']" to appear
* waiting up to "60" seconds for "[data-testid='request-to-join-button']" to appear
* clicking on "[data-testid='request-to-join-button']"
* Switching to main browser
* waiting up to "60" seconds for "[data-testid='participants-request-count']" to appear
* Opening call participants panel
* clicking on "[data-testid='requested-section'] [title='Decline']"
* waiting for "[data-testid='requested-section']" to disappear
* switching to temp browser "outsider-browser-4"
* waiting for "[data-testid='waiting-to-join-button']" to disappear
* verifying "[data-testid='call-window']" is not visible

## CL-11 Requester withdraws their request to join
* Using browser
* Logging in user "user-119" on temp browser "member-browser-5"
* Logging in user "user-120" on temp browser "outsider-browser-5"
* Ensuring user "user-118" is logged in
* creating "public" channel "channel-call-11" via API for user "user-118" in project "project-1" with members "user-119"
* Starting call in current channel
* switching to temp browser "outsider-browser-5"
* opening stored path "user-118.channels.channel-call-11.url"
* clicking on "[data-track-name='JOIN_CHANNEL_BUTTON_CLICK']"
* waiting for "[data-testid='message-input']" to appear
* waiting up to "60" seconds for "[data-testid='request-to-join-button']" to appear
* clicking on "[data-testid='request-to-join-button']"
* waiting for "[data-testid='waiting-to-join-button']" to appear
* clicking on "[data-testid='waiting-to-join-button-stop']"
* waiting for "[data-testid='request-to-join-button']" to appear
* Switching to main browser
* waiting for "[data-testid='participants-request-count']" to disappear

## CL-80 A non-member can't see a live call in a private channel
* Using browser
* Logging in user "user-122" on temp browser "member-browser-6"
* Logging in user "user-123" on temp browser "outsider-browser-6"
* Ensuring user "user-121" is logged in
* creating "private" channel "channel-call-80" via API for user "user-121" in project "project-1" with members "user-122"
* starting call "call-80" via API for user "user-121" in channel "channel-call-80"
* making call "call-80" of user "user-121" live through the test fixture
* switching to temp browser "member-browser-6"
* opening stored path "user-121.channels.channel-call-80.url"
* Waiting for live call in current conversation
* switching to temp browser "outsider-browser-6"
* opening stored path "user-121.channels.channel-call-80.url"
* waiting for network to be idle
* waiting for sync engine to settle
* verifying text containing "A call is going on" is not visible in "body"
* verifying "[data-testid='request-to-join-button']" is not visible
* verifying "[data-testid='join-button']" is not visible
