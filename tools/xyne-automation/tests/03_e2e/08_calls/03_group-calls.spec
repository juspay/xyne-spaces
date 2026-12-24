# Group Calls E2E Flow
> Initiate and join calls from a group conversation. Each scenario owns its three users
> (user-31 to user-36), so its group DM and call are its own.
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## User starts call from group chat
tags: quarantine
* Using browser
* Logging in user "user-32" on temp browser "member-browser-1"
* Logging in user "user-33" on temp browser "member-browser-2"
* Ensuring user "user-31" is logged in
* Opening group DM with users "user-32" and "user-33"
* typing "Hello team" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* Starting call in current DM
* Verifying participant count is "1"

## User joins ongoing group call
tags: quarantine
* Using browser
* Logging in user "user-34" on temp browser "caller-browser-1"
* Logging in user "user-36" on temp browser "member-browser-3"
* Ensuring user "user-35" is logged in
* switching to temp browser "caller-browser-1"
* Opening group DM with users "user-35" and "user-36"
* typing "Hello team" in "[data-testid='message-input']"
* clicking on "[data-testid='send-message-button']"
* waiting for "[data-testid='virtuoso-item-list']" to appear
* Starting call in current DM
* Switching to main browser
* Accepting incoming call
* Verifying participant count is "2"
