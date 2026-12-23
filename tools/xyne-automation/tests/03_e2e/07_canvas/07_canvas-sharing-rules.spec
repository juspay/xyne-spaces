# Canvas Sharing Rules
> CV-60–70. Role rules are checked through the same sync mutations the share modal sends, as
> the browser's own user. Each scenario makes its own standalone canvas owned by user-14.

## CV-60 An editor cannot make someone an owner
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-60"
* Logging in user "user-16" on temp browser "viewer-browser-60"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-60" via API for user "user-14"
* sharing canvas "canvas-60" of user "user-14" with user "user-15" as "EDITOR"
* sharing canvas "canvas-60" of user "user-14" with user "user-16" as "VIEWER"
* switching to temp browser "editor-browser-60"
* sending sync mutation "canvas.updateParticipantRole" with args "canvasId=user:user-14.canvases.canvas-60.id, userId=user:user-16.id, role=OWNER, timestamp=$now"
* verifying sync mutation was rejected with "Editors cannot grant owner role"

## CV-61 An editor cannot remove an owner
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-61"
* Logging in user "user-16" on temp browser "owner-browser-61"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-61" via API for user "user-14"
* sharing canvas "canvas-61" of user "user-14" with user "user-15" as "EDITOR"
* sharing canvas "canvas-61" of user "user-14" with user "user-16" as "OWNER"
* switching to temp browser "editor-browser-61"
* sending sync mutation "canvas.removeParticipant" with args "canvasId=user:user-14.canvases.canvas-61.id, userId=user:user-16.id"
* verifying sync mutation was rejected with "Editors cannot remove owners"

## CV-62 An editor cannot change an owner's role
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-62"
* Logging in user "user-16" on temp browser "owner-browser-62"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-62" via API for user "user-14"
* sharing canvas "canvas-62" of user "user-14" with user "user-15" as "EDITOR"
* sharing canvas "canvas-62" of user "user-14" with user "user-16" as "OWNER"
* switching to temp browser "editor-browser-62"
* sending sync mutation "canvas.updateParticipantRole" with args "canvasId=user:user-14.canvases.canvas-62.id, userId=user:user-16.id, role=VIEWER, timestamp=$now"
* verifying sync mutation was rejected with "Editors cannot change owner roles"

## CV-63 Another owner cannot change the creator's role, and the share modal locks the creator
* Using browser
* Logging in user "user-16" on temp browser "owner-browser-63"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-63" via API for user "user-14"
* sharing canvas "canvas-63" of user "user-14" with user "user-16" as "OWNER"
* switching to temp browser "owner-browser-63"
* sending sync mutation "canvas.updateParticipantRole" with args "canvasId=user:user-14.canvases.canvas-63.id, userId=user:user-14.id, role=VIEWER, timestamp=$now"
* verifying sync mutation was rejected with "Cannot change canvas creator's role"
* opening canvas "canvas-63" of user "user-14"
* clicking on "[data-testid='canvas-share-button']"
* waiting for "[data-testid='canvas-share-modal']" to appear
* verifying "(Creator)" is visible in "[data-testid='canvas-share-modal']"

## CV-64 A viewer cannot manage sharing
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-64"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-64" via API for user "user-14"
* sharing canvas "canvas-64" of user "user-14" with user "user-15" as "VIEWER"
* switching to temp browser "viewer-browser-64"
* opening canvas "canvas-64" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* clicking on "[data-testid='canvas-share-button']"
* waiting for "[data-testid='canvas-share-modal']" to appear
* verifying "Who has access" is visible in "[data-testid='canvas-share-modal']"
* verifying "[data-testid='canvas-user-search-input']" is not visible
* verifying "[data-testid='canvas-visibility-select']" is not visible
* verifying "[data-testid='canvas-share-modal'] [aria-label='Change role']" is not visible

## CV-65 Sharing with a user group gives its members access
* Using browser
* Logging in user "user-2" on temp browser "member-browser-65"
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-65" via API for user "admin-1"
* sending sync mutation "canvas.addGroupParticipant" with args "canvasId=user:admin-1.canvases.canvas-65.id, userGroupId=user:admin-1.userGroups.group-1.id, role=VIEWER, participantId=$uuid, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "member-browser-65"
* opening canvas "canvas-65" of user "admin-1"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* verifying "[data-testid='canvas-screen-not-found']" is not visible

## CV-66 Sharing with a channel gives its members access
* Using browser
* Logging in user "user-2" on temp browser "member-browser-66"
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-66" via API for user "admin-1"
* sending sync mutation "canvas.addChannelParticipant" with args "canvasId=user:admin-1.canvases.canvas-66.id, channelId=user:admin-1.channels.channel-1.id, role=EDITOR, participantId=$uuid, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "member-browser-66"
* opening canvas "canvas-66" of user "admin-1"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear

## CV-67 A canvas cannot be shared with a channel the sharer is not in
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-67" via API for user "user-14"
* sending sync mutation "canvas.addChannelParticipant" with args "canvasId=user:user-14.canvases.canvas-67.id, channelId=user:admin-1.channels.channel-1.id, role=VIEWER, participantId=$uuid, timestamp=$now"
* verifying sync mutation was rejected with "You must be a member of this channel to add it as a canvas participant"

## CV-68 Sharing a canvas notifies the person it is shared with
* Using browser
* Logging in user "user-16" on temp browser "viewer-browser-68"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-68" via API for user "user-14"
* sharing canvas "canvas-68" of user "user-14" with user "user-16" as "VIEWER"
* switching to temp browser "viewer-browser-68"
* navigating via sidebar to "activity"
* waiting for text "user:user-14.canvases.canvas-68.title" to appear in "[data-testid='activity-sidebar']"
* verifying "shared a canvas with you" is visible in "[data-testid='activity-sidebar']"

## CV-69 Inviting an external user by email validates the address
> Quarantined: the client does not validate the address format.
tags: quarantine
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-69" via API for user "admin-1"
* opening canvas "canvas-69" of user "admin-1"
* clicking on "[data-testid='canvas-share-button']"
* waiting for "[data-testid='canvas-external-email-input']" to appear
* typing "not-an-email" in "[data-testid='canvas-external-email-input']"
* clicking button with text "Invite"
* waiting for text "valid email" to appear in "body"
* verifying text containing "Invitation sent" is not visible in "body"
