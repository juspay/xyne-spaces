# Cmd+K Target Privacy E2E Flow
> /chat and /call pick people and channels from the user's own list: a private channel shows up
> only for its members. user-91 (channel owner) and user-92 (outsider) belong to this spec.

## A private channel is offered to its member but not to a non-member
* Using browser
* Logging in user "user-92" on temp browser "outsider-browser-9"
* Ensuring user "user-91" is logged in
* creating "private" channel "channel-cmdk-private" via API for user "user-91" in project "project-1" with members ""
* Opening command menu
* Typing "/chat user:user-91.channels.channel-cmdk-private.name" in command menu
* verifying "user:user-91.channels.channel-cmdk-private.name" is visible in "[role='dialog'] [cmdk-list]"
* pressing "Escape"
* switching to temp browser "outsider-browser-9"
* Opening command menu
* Typing "/chat user:user-91.channels.channel-cmdk-private.name" in command menu
* verifying "No matches" is visible in "[role='dialog'] [cmdk-root]"

## /call does not offer the user themselves
* Using browser
* Ensuring user "user-91" is logged in
* Opening command menu
* Typing "/call user:user-91.name" in command menu
* waiting for "[role='dialog'] [cmdk-list]" to appear
* waiting for network to be idle fast
* verifying text containing "user:user-91.email" is not visible in "[role='dialog'] [cmdk-list]"
