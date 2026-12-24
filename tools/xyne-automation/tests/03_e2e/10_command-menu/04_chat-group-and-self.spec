# Cmd+K /chat to a Group DM and to Yourself E2E Flow
> /chat targets that aren't one other person. user-93 (creator), user-94 and user-95 (members) own
> the group DM; user-96 messages themselves. Only this spec uses them.

## /chat to a group DM -> every member receives the message
* Using browser
* Logging in user "user-94" on temp browser "member-browser-11"
* Logging in user "user-95" on temp browser "member-browser-12"
* Ensuring user "user-93" is logged in
* generating net-new message details "message-first" with text "Group started" in dm "dm-cmdk-group" for user "user-93"
* Creating group DM with users "user-94" and "user-95"
* Sending stored message "message-first" in dm "dm-cmdk-group" for user "user-93"
* Opening command menu
* Typing "/chat user:user-94.name" in command menu
* Picking the first group DM in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* generating net-new message details "message-cmdk" with text "Hello group via cmdk" in dm "dm-cmdk-group" for user "user-93"
* typing stored user "user-93" dm "dm-cmdk-group" message "message-cmdk" in "[role='dialog'] [data-testid='message-input']"
* Sending command menu message
* switching to temp browser "member-browser-11"
* Opening DM from user "user-95"
* waiting for stored user "user-93" dm "dm-cmdk-group" message "message-cmdk" to appear in virtuoso list
* Verifying stored message "message-cmdk" in dm "dm-cmdk-group" for user "user-93" is visible in current conversation
* switching to temp browser "member-browser-12"
* Opening DM from user "user-94"
* waiting for stored user "user-93" dm "dm-cmdk-group" message "message-cmdk" to appear in virtuoso list
* Verifying stored message "message-cmdk" in dm "dm-cmdk-group" for user "user-93" is visible in current conversation

## /chat to yourself -> the note lands in your own DM
* Using browser
* Ensuring user "user-96" is logged in
* Opening command menu
* Typing "/chat user:user-96.name" in command menu
* Picking "user:user-96.name" in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* generating net-new message details "message-self" with text "Note to self via cmdk" in dm "dm-cmdk-self" for user "user-96"
* typing stored user "user-96" dm "dm-cmdk-self" message "message-self" in "[role='dialog'] [data-testid='message-input']"
* Sending command menu message
* Opening DM from user "user-96"
* waiting for stored user "user-96" dm "dm-cmdk-self" message "message-self" to appear in virtuoso list
* Verifying stored message "message-self" in dm "dm-cmdk-self" for user "user-96" is visible in current conversation
