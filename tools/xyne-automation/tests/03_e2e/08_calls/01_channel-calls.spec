# Channel Calls E2E Flow
> CL-01 to CL-03 in docs/test-plans/calls.md. Each scenario makes its own channel and owns its
> users (user-19 to user-24): starting a call in a channel with a live call joins that call, and a
> user is in one call at a time, so sharing either would let parallel scenarios meet.
> The join button only renders once LiveKit's participant_joined webhook has created
> the call row and channel message on the backend — in the Docker test stack the
> backend container answers to host.docker.internal for this (docker-compose.test.yml).
> Quarantined (`tags: quarantine`): since #4424 the backend gets LiveKit join tokens only through the
> egress gateway, which the public test stack does not run, so no call window opens. Remove the tags once
> the backend can sign without the gateway again, or the stack runs one.

## CL-01 Member starts a call from a channel
tags: quarantine
* Using browser
* Logging in user "user-20" on temp browser "member-browser-1"
* Ensuring user "user-19" is logged in
* creating "private" channel "channel-call-01" via API for user "user-19" in project "project-1" with members "user-20"
* Starting call in current channel
* Verifying participant count is "1"

## CL-02 Channel member sees the live call in chat
tags: quarantine
* Using browser
* Logging in user "user-22" on temp browser "member-browser-2"
* Ensuring user "user-21" is logged in
* creating "private" channel "channel-call-02" via API for user "user-21" in project "project-1" with members "user-22"
* Starting call in current channel
* switching to temp browser "member-browser-2"
* opening stored path "user-21.channels.channel-call-02.url"
* Waiting for live call in current conversation
* verifying text "A call is going on" is visible in "[data-testid='virtuoso-item-list']"

## CL-03 Channel member joins the live call
tags: quarantine
* Using browser
* Logging in user "user-24" on temp browser "member-browser-3"
* Ensuring user "user-23" is logged in
* creating "private" channel "channel-call-03" via API for user "user-23" in project "project-1" with members "user-24"
* Starting call in current channel
* switching to temp browser "member-browser-3"
* opening stored path "user-23.channels.channel-call-03.url"
* Joining live call in current conversation
* Verifying participant count is "2"
* Switching to main browser
* Verifying participant count is "2"
