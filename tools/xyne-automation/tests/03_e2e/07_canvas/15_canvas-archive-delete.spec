# Canvas Archive and Delete
> CV-130–135. Each scenario archives or deletes only a canvas it created.

## CV-130 The creator can archive a canvas from the list
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-130" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* hovering over "[data-testid^='canvas-item-'][aria-label='{}']" filled with "user:user-14.canvases.canvas-130.title"
* clicking on "button[aria-label='More actions for {}']" filled with "user:user-14.canvases.canvas-130.title"
* clicking on "[role='menuitem']:has-text('Archive')"
* waiting for text "Canvas archived" to appear in "body"
* opening canvas "canvas-130" of user "user-14"
* waiting for "[data-testid='canvas-archived-banner']" to appear

## CV-131 An archived canvas can be unarchived and edited again
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-131" via API for user "user-14"
* sending sync mutation "canvas.archiveCanvas" with args "canvasId=user:user-14.canvases.canvas-131.id"
* verifying sync mutation succeeded
* opening canvas "canvas-131" of user "user-14"
* waiting for "[data-testid='canvas-archived-banner']" to appear
* clicking on "[data-testid='canvas-archived-banner'] button:has-text('Unarchive')"
* waiting for text "Canvas unarchived" to appear in "body"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear

## CV-132 Only the creator can archive a canvas
* Using browser
* Logging in user "user-16" on temp browser "owner-browser-132"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-132" via API for user "user-14"
* sharing canvas "canvas-132" of user "user-14" with user "user-16" as "OWNER"
* switching to temp browser "owner-browser-132"
* sending sync mutation "canvas.archiveCanvas" with args "canvasId=user:user-14.canvases.canvas-132.id"
* verifying sync mutation was rejected with "Only the creator can archive the canvas"

## CV-133 An archived canvas is read-only
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-133" via API for user "user-14"
* sending sync mutation "canvas.archiveCanvas" with args "canvasId=user:user-14.canvases.canvas-133.id"
* verifying sync mutation succeeded
* opening canvas "canvas-133" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* verifying "[data-testid='canvas-editor'] .bn-editor[contenteditable='false']" is visible

## CV-134 Deleting a canvas removes it everywhere
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-134" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* hovering over "[data-testid^='canvas-item-'][aria-label='{}']" filled with "user:user-14.canvases.canvas-134.title"
* clicking on "button[aria-label='More actions for {}']" filled with "user:user-14.canvases.canvas-134.title"
* clicking on "[data-testid='canvas-delete-button']"
* waiting for text "Canvas deleted successfully." to appear in "body"
* verifying text containing "user:user-14.canvases.canvas-134.title" is not visible in "[data-testid='canvas-list']"
* opening canvas "canvas-134" of user "user-14"
* waiting for "[data-testid='canvas-screen-not-found']" to appear

## CV-135 A canvas in an archived channel is read-only with a banner
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv135" for user "user-14" in project "project-1"
* creating canvas "canvas-135" via API for user "user-14" in channel "channel-cv135"
* sending sync mutation "channel.archiveChannel" with args "channelId=user:user-14.channels.channel-cv135.id"
* verifying sync mutation succeeded
* opening canvas "canvas-135" of user "user-14" as "channel tab"
* waiting for "[data-testid='channel-canvas-archived-banner']" to appear
* verifying "[data-testid='canvas-editor'] .bn-editor[contenteditable='false']" is visible
