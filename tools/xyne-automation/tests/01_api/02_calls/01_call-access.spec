# Calls API Access
> CL-65 to CL-67, CL-69g and CL-110 to CL-120 in docs/test-plans/calls.md.
> user-89 starts or organizes every call, user-90 is a member of its channel and user-91 is an
> outsider. Each scenario makes its own channel. A call started through the API stays PENDING
> (nobody joins its LiveKit room), so it never rings anyone and never meets another scenario.
> An outsider can't see a call at all, so the backend answers 404 for them rather than 403.
> Routes take the call's externalId.

## CL-110 Starting a call needs a logged-in user
* sending POST request to "/api/calls/initiate"
* verifying response status is "401"

## CL-111 A non-member can't start a call in a private channel
* Using browser
* Logging in user "user-91" on temp browser "outsider-browser-1"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-111" via API for user "user-89" in project "project-1" with members ""
* switching to temp browser "outsider-browser-1"
* sending call start request for channel "channel-api-111" of user "user-89"
* verifying response status is "404"

## CL-112 Starting a call returns a LiveKit token
* Using browser
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-112" via API for user "user-89" in project "project-1" with members ""
* sending call start request for channel "channel-api-112" of user "user-89"
* verifying response status is "200"
* verifying response contains property "token"
* verifying response contains property "externalId"

## CL-113 A participant who is not the host can't end the call for everyone
* Using browser
* Logging in user "user-90" on temp browser "member-browser-1"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-113" via API for user "user-89" in project "project-1" with members "user-90"
* starting call "call-api-113" via API for user "user-89" in channel "channel-api-113"
* switching to temp browser "member-browser-1"
* sending "POST" to call "call-api-113" of user "user-89" at "end-for-all" with args ""
* verifying response status is "403"
* verifying response property "error" equals "Only the call host can end the call for everyone"

## CL-113a An outsider can't end someone else's call
* Using browser
* Logging in user "user-91" on temp browser "outsider-browser-2"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-113a" via API for user "user-89" in project "project-1" with members ""
* starting call "call-api-113a" via API for user "user-89" in channel "channel-api-113a"
* switching to temp browser "outsider-browser-2"
* sending "POST" to call "call-api-113a" of user "user-89" at "end-for-all" with args ""
* verifying response status is "404"

## CL-114 Host-only controls reject a participant who is not the host
* Using browser
* Logging in user "user-90" on temp browser "member-browser-2"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-114" via API for user "user-89" in project "project-1" with members "user-90"
* starting call "call-api-114" via API for user "user-89" in channel "channel-api-114"
* switching to temp browser "member-browser-2"
* sending "POST" to call "call-api-114" of user "user-89" at "mute-all" with args ""
* verifying response status is "403"
* sending "POST" to call "call-api-114" of user "user-89" at "mute-participant" with args "participantUserId=user:user-89.id"
* verifying response status is "403"
* sending "POST" to call "call-api-114" of user "user-89" at "remove-participant" with args "participantUserId=user:user-89.id"
* verifying response status is "403"
* sending "POST" to call "call-api-114" of user "user-89" at "host-controls" with args "turnOffAudio=true"
* verifying response status is "403"

## CL-115 An outsider can't decline a call they were never invited to
* Using browser
* Logging in user "user-91" on temp browser "outsider-browser-3"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-115" via API for user "user-89" in project "project-1" with members ""
* starting call "call-api-115" via API for user "user-89" in channel "channel-api-115"
* switching to temp browser "outsider-browser-3"
* sending "POST" to call "call-api-115" of user "user-89" at "decline" with args ""
* verifying response status is "404"

## CL-116 Scheduling rejects a start time in the past
* Using browser
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-116a" via API for user "user-89" in project "project-1" with members ""
* sending schedule request for channel "channel-api-116a" of user "user-89" titled "Past call" from "-10" to "20" minutes from now
* verifying response status is "400"

## CL-116b Scheduling rejects a call without a title
* Using browser
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-116b" via API for user "user-89" in project "project-1" with members ""
* sending schedule request for channel "channel-api-116b" of user "user-89" titled "" from "10" to "40" minutes from now
* verifying response status is "400"

## CL-116c Scheduling rejects an end before the start
* Using browser
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-116c" via API for user "user-89" in project "project-1" with members ""
* sending schedule request for channel "channel-api-116c" of user "user-89" titled "Backwards call" from "40" to "10" minutes from now
* verifying response status is "400"

## CL-118 An invitee can't edit or cancel the organizer's scheduled call
* Using browser
* Logging in user "user-90" on temp browser "member-browser-3"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-118" via API for user "user-89" in project "project-1" with members "user-90"
* creating scheduled call "call-api-118" via API for user "user-89" in channel "channel-api-118" with invitees "user-90" starting in "30" minutes
* switching to temp browser "member-browser-3"
* sending "POST" to call "call-api-118" of user "user-89" at "update" with args "title=Renamed by invitee"
* verifying response status is "403"
* sending "DELETE" to call "call-api-118" of user "user-89" at "" with args ""
* verifying response status is "403"

## CL-119 An outsider reading a call's participants gets an empty list
* Using browser
* Logging in user "user-91" on temp browser "outsider-browser-4"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-119" via API for user "user-89" in project "project-1" with members ""
* starting call "call-api-119" via API for user "user-89" in channel "channel-api-119"
* switching to temp browser "outsider-browser-4"
* sending "GET" to call "call-api-119" of user "user-89" at "participants" with args ""
* verifying response status is "200"
* verifying response list "participants" is empty

## CL-120 The LiveKit webhook rejects an unsigned event
* Using browser
* sending LiveKit webhook with an invalid signature
* verifying response status is "400"

## CL-65 An invitee accepts a scheduled call
* Using browser
* Logging in user "user-90" on temp browser "member-browser-4"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-65" via API for user "user-89" in project "project-1" with members "user-90"
* creating scheduled call "call-api-65" via API for user "user-89" in channel "channel-api-65" with invitees "user-90" starting in "30" minutes
* switching to temp browser "member-browser-4"
* sending "POST" to call "call-api-65" of user "user-89" at "rsvp" with args "status=ACCEPTED"
* verifying response status is "200"
* verifying response property "rsvpStatus" equals "ACCEPTED"

## CL-66 An invitee hides a scheduled call, the organizer can't
* Using browser
* Logging in user "user-90" on temp browser "member-browser-5"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-66" via API for user "user-89" in project "project-1" with members "user-90"
* creating scheduled call "call-api-66" via API for user "user-89" in channel "channel-api-66" with invitees "user-90" starting in "30" minutes
* sending "POST" to call "call-api-66" of user "user-89" at "hide" with args ""
* verifying response status is "403"
* switching to temp browser "member-browser-5"
* sending "POST" to call "call-api-66" of user "user-89" at "hide" with args ""
* verifying response status is "200"

## CL-67 The organizer creates a recurring series and cancels it
* Using browser
* Logging in user "user-90" on temp browser "member-browser-6"
* Ensuring user "user-89" is logged in
* creating "private" channel "channel-api-67" via API for user "user-89" in project "project-1" with members "user-90"
* creating recurring call series "call-api-67" via API for user "user-89" in channel "channel-api-67" with invitees "user-90"
* switching to temp browser "member-browser-6"
* sending DELETE to series "call-api-67" of user "user-89"
* verifying response status is "403"
* Switching to main browser
* sending DELETE to series "call-api-67" of user "user-89"
* verifying response status is "200"
