# Xyne Desk setup, Slack and connections

## Only admins can configure the workspace shared Desk mailbox
* using browser
* Ensuring user "admin-1" is logged in
* configuring mock Desk shared mailbox for user "admin-1"
user-1 is the baseline workspace OWNER (first login creates the org); user-2 is a plain MEMBER.
* Ensuring user "user-2" is logged in
* verifying user "user-2" cannot configure mock Desk shared mailbox

## Create Slack desk channel and receive a Slack message as a Desk ticket
* using browser
* Ensuring user "admin-1" is logged in
* Creating Slack Desk channel "channel-desk-slack-happy-flow" for user "admin-1" in project "project-1"
* generating mock Slack Desk message "slack-message-1"
* injecting mock Slack Desk message "slack-message-1" into channel "channel-desk-slack-happy-flow" for user "admin-1"
* verifying mock Desk email "slack-message-1" was ingested

## Personal mailbox can disconnect and reconnect through mock Desk setup
* using browser
* Ensuring user "admin-1" is logged in
* Creating personal Desk channel "channel-desk-connect-lifecycle" for user "admin-1" in project "project-1"
* verifying Desk channel "channel-desk-connect-lifecycle" is connected for user "admin-1"
* disconnecting Desk mailbox for channel "channel-desk-connect-lifecycle" user "admin-1"
* verifying Desk channel "channel-desk-connect-lifecycle" is disconnected for user "admin-1"
* reconnecting mock Desk mailbox for channel "channel-desk-connect-lifecycle" user "admin-1"
* verifying Desk channel "channel-desk-connect-lifecycle" is connected for user "admin-1"

## Slack Desk channel can disconnect after mock connect
* using browser
* Ensuring user "admin-1" is logged in
* Creating Slack Desk channel "channel-desk-slack-connect-lifecycle" for user "admin-1" in project "project-1"
* verifying Desk channel "channel-desk-slack-connect-lifecycle" is connected for user "admin-1"
* disconnecting Slack Desk channel "channel-desk-slack-connect-lifecycle" for user "admin-1"
* verifying Desk channel "channel-desk-slack-connect-lifecycle" is disconnected for user "admin-1"
