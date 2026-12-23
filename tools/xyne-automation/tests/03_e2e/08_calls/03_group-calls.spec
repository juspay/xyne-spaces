# Group Calls E2E Flow
> Initiate and join calls from a group conversation. Each scenario owns its three users
> (user-31 to user-36), so its group DM and call are its own. The group DM is made through the
> API (POST /api/users/me/dms with two or more people), not the new-DM form.

## User starts call from group chat
* Using browser
* Logging in user "user-32" on temp browser "member-browser-1"
* Logging in user "user-33" on temp browser "member-browser-2"
* Ensuring user "user-31" is logged in
* creating group dm "dm-group-start" via API for user "user-31" with users "user-32,user-33"
* opening stored path "user-31.dms.dm-group-start.url"
* Starting call in current DM
* Verifying participant count is "1"

## User joins ongoing group call
* Using browser
* Logging in user "user-34" on temp browser "caller-browser-1"
* Logging in user "user-36" on temp browser "member-browser-3"
* Ensuring user "user-35" is logged in
* switching to temp browser "caller-browser-1"
* creating group dm "dm-group-join" via API for user "user-34" with users "user-35,user-36"
* opening stored path "user-34.dms.dm-group-join.url"
* Starting call in current DM
* Switching to main browser
* Accepting incoming call
* Verifying participant count is "2"
