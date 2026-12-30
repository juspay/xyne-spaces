# Call Scheduling Form E2E Flow
> CL-60, CL-62, CL-63, CL-69a, CL-69e and CL-69j in docs/test-plans/calls.md. Each scenario owns
> its users (user-172 to user-183), so a title is unique within every list it checks.
> The form starts at the next half hour, so a new call lands in the calls page's default "today"
> list (except in the last half hour of the day). A typed email plus Enter picks that exact person.
> Only the organizer gets Edit Call and Delete Call in an upcoming call's menu.

## CL-60 Organizer schedules a call through the form and the invitee sees it
* Using browser
* Logging in user "user-173" on temp browser "invitee-browser-1"
* Ensuring user "user-172" is logged in
* navigating via sidebar to "calls"
* clicking on "[data-testid='schedule-call-option']"
* waiting for "[data-testid='schedule-call-modal']" to appear
* typing "Form scheduled call 60" in "[data-testid='schedule-call-title-input']"
* typing stored user "user-173" field "email" in "[data-testid='schedule-call-modal'] [data-testid='search-participants-input']"
* pressing "Enter"
* verifying stored user "user-173" field "name" is visible in "[data-testid='schedule-call-modal']"
* clicking on "[data-testid='schedule-call-submit-button']"
* waiting for "[data-testid='schedule-call-modal']" to disappear
* verifying "Form scheduled call 60" is visible in "[data-testid='upcoming-call-row']"
* switching to temp browser "invitee-browser-1"
* navigating via sidebar to "calls"
* verifying "Form scheduled call 60" is visible in "[data-testid='upcoming-call-row']"

## CL-69a The form asks for at least one person
* Using browser
* Ensuring user "user-174" is logged in
* navigating via sidebar to "calls"
* clicking on "[data-testid='schedule-call-option']"
* waiting for "[data-testid='schedule-call-modal']" to appear
* typing "Call with nobody" in "[data-testid='schedule-call-title-input']"
* clicking on "[data-testid='schedule-call-submit-button']"
* verifying "Add at least one person" is visible in "body"
* verifying "[data-testid='schedule-call-modal']" is visible

## CL-62 Organizer renames a scheduled call and the invitee sees the new title
* Using browser
* Logging in user "user-176" on temp browser "invitee-browser-2"
* Ensuring user "user-175" is logged in
* creating "private" channel "channel-call-62" via API for user "user-175" in project "project-1" with members "user-176"
* creating scheduled call "call-62" via API for user "user-175" in channel "channel-call-62" with invitees "user-176" starting in "10" minutes
* navigating via sidebar to "calls"
* clicking on "[data-testid='upcoming-call-more-options-button']"
* clicking on "[data-testid='edit-upcoming-call']"
* waiting for "[data-testid='schedule-call-modal']" to appear
* typing "Renamed call 62" in "[data-testid='schedule-call-title-input']"
* clicking on "[data-testid='schedule-call-submit-button']"
* waiting for "[data-testid='schedule-call-modal']" to disappear
* verifying "Renamed call 62" is visible in "[data-testid='upcoming-call-row']"
* switching to temp browser "invitee-browser-2"
* navigating via sidebar to "calls"
* verifying "Renamed call 62" is visible in "[data-testid='upcoming-call-row']"

## CL-63 Organizer deletes a scheduled call and it leaves the invitee's list
* Using browser
* Logging in user "user-178" on temp browser "invitee-browser-3"
* Ensuring user "user-177" is logged in
* creating "private" channel "channel-call-63" via API for user "user-177" in project "project-1" with members "user-178"
* creating scheduled call "call-63" via API for user "user-177" in channel "channel-call-63" with invitees "user-178" starting in "10" minutes
* switching to temp browser "invitee-browser-3"
* navigating via sidebar to "calls"
* verifying "user:user-177.calls.call-63.title" is visible in "body"
* Switching to main browser
* navigating via sidebar to "calls"
* clicking on "[data-testid='upcoming-call-more-options-button']"
* clicking on "[data-testid='delete-upcoming-call']"
* waiting for "[data-testid='delete-call-modal']" to appear
* clicking on "[data-testid='confirm-delete-call-button']"
* waiting for "[data-testid='upcoming-call-row']" to disappear
* switching to temp browser "invitee-browser-3"
* waiting for "[data-testid='upcoming-call-row']" to disappear

## CL-69j An invitee can't edit or delete the organizer's scheduled call
* Using browser
* Logging in user "user-180" on temp browser "invitee-browser-4"
* Ensuring user "user-179" is logged in
* creating "private" channel "channel-call-69j" via API for user "user-179" in project "project-1" with members "user-180"
* creating scheduled call "call-69j" via API for user "user-179" in channel "channel-call-69j" with invitees "user-180" starting in "10" minutes
* switching to temp browser "invitee-browser-4"
* navigating via sidebar to "calls"
* clicking on "[data-testid='upcoming-call-more-options-button']"
* waiting for "[data-testid='copy-upcoming-call-link']" to appear
* verifying "[data-testid='edit-upcoming-call']" is not visible
* verifying "[data-testid='delete-upcoming-call']" is not visible

## CL-69e An invitee taken off a scheduled call no longer sees it
* Using browser
* Logging in user "user-182" on temp browser "invitee-browser-5"
* Logging in user "user-183" on temp browser "invitee-browser-6"
* Ensuring user "user-181" is logged in
* creating "private" channel "channel-call-69e" via API for user "user-181" in project "project-1" with members "user-182,user-183"
* creating scheduled call "call-69e" via API for user "user-181" in channel "channel-call-69e" with invitees "user-182,user-183" starting in "10" minutes
* sending "POST" to call "call-69e" of user "user-181" at "update" with args "targetUserIds=[user:user-183.id]"
* verifying response status is "200"
* switching to temp browser "invitee-browser-6"
* navigating via sidebar to "calls"
* verifying "user:user-181.calls.call-69e.title" is visible in "body"
* switching to temp browser "invitee-browser-5"
* navigating via sidebar to "calls"
* verifying text "No Calls Yet" is visible in "body"
* verifying "[data-testid='upcoming-call-row']" is not visible
