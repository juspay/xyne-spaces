# Canvas Access by Role
> CV-55–59, 71, 160, 162. Each scenario makes its own standalone canvas, owned by user-14, so
> nobody else can open it until the scenario shares it. Only the canvas specs use user-14
> to user-18.

## CV-55 Viewer cannot edit the canvas
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-55"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-55" via API for user "user-14"
* sharing canvas "canvas-55" of user "user-14" with user "user-15" as "VIEWER"
* switching to temp browser "viewer-browser-55"
* opening canvas "canvas-55" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* verifying "[data-testid='canvas-editor'] .bn-editor[contenteditable='false']" is visible
* verifying "[data-testid='canvas-title-input'][readonly]" is visible

## CV-162 Viewer cannot edit the canvas through the sync API
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-162"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-162" via API for user "user-14"
* sharing canvas "canvas-162" of user "user-14" with user "user-15" as "VIEWER"
* switching to temp browser "viewer-browser-162"
* sending sync mutation "canvas.update" with args "id=user:user-14.canvases.canvas-162.id, title=Renamed by a viewer, timestamp=$now"
* verifying sync mutation was rejected with "You do not have permission to edit this canvas"

## CV-56 A restricted canvas does not open for someone it is not shared with
* Using browser
* Logging in user "user-17" on temp browser "outsider-browser-56"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-56" via API for user "user-14"
* switching to temp browser "outsider-browser-56"
* opening canvas "canvas-56" of user "user-14"
* waiting for "[data-testid='canvas-screen-not-found']" to appear
* verifying "[data-testid='canvas-editor']" is not visible

## CV-160 A restricted canvas refuses an editor session to someone it is not shared with
* Using browser
* Logging in user "user-17" on temp browser "outsider-browser-160"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-160" via API for user "user-14"
* switching to temp browser "outsider-browser-160"
* requesting a session for canvas "canvas-160" of user "user-14"
* verifying response status is "404"

## CV-57 Anyone with the link in the workspace can view the canvas
* Using browser
* Logging in user "user-17" on temp browser "outsider-browser-57"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-57" via API for user "user-14"
* sending sync mutation "canvas.update" with args "id=user:user-14.canvases.canvas-57.id, visibility=PUBLIC, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "outsider-browser-57"
* opening canvas "canvas-57" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* verifying "[data-testid='canvas-screen-not-found']" is not visible

## CV-58 A viewer changed to an editor can edit the canvas after reopening it
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-58"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-58" via API for user "user-14"
* sharing canvas "canvas-58" of user "user-14" with user "user-15" as "VIEWER"
* switching to temp browser "viewer-browser-58"
* opening canvas "canvas-58" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* switching to main browser
* sending sync mutation "canvas.updateParticipantRole" with args "canvasId=user:user-14.canvases.canvas-58.id, userId=user:user-15.id, role=EDITOR, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "viewer-browser-58"
* opening canvas "canvas-58" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear

## CV-58 A viewer changed to an editor can edit without reopening the canvas
> Quarantined: the open canvas stays read-only until it is reopened.
tags: quarantine
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-581"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-58-live" via API for user "user-14"
* sharing canvas "canvas-58-live" of user "user-14" with user "user-15" as "VIEWER"
* switching to temp browser "viewer-browser-581"
* opening canvas "canvas-58-live" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* switching to main browser
* sending sync mutation "canvas.updateParticipantRole" with args "canvasId=user:user-14.canvases.canvas-58-live.id, userId=user:user-15.id, role=EDITOR, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "viewer-browser-581"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear

## CV-59 Removing a participant takes away their access
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-59"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-59" via API for user "user-14"
* sharing canvas "canvas-59" of user "user-14" with user "user-15" as "EDITOR"
* switching to temp browser "viewer-browser-59"
* opening canvas "canvas-59" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* switching to main browser
* sending sync mutation "canvas.removeParticipant" with args "canvasId=user:user-14.canvases.canvas-59.id, userId=user:user-15.id"
* verifying sync mutation succeeded
* switching to temp browser "viewer-browser-59"
* requesting a session for canvas "canvas-59" of user "user-14"
* verifying response status is "404"
* opening canvas "canvas-59" of user "user-14"
* waiting for "[data-testid='canvas-screen-not-found']" to appear

## CV-71 A user from another workspace cannot open the canvas
tags: quarantine
* Using browser
* Logging in user "user-18" on temp browser "secondary-browser-71"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-71" via API for user "user-14"
* sending sync mutation "canvas.update" with args "id=user:user-14.canvases.canvas-71.id, visibility=PUBLIC, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "secondary-browser-71"
* requesting a session for canvas "canvas-71" of user "user-14"
* verifying response status is "404"
* opening canvas "canvas-71" of user "user-14"
* waiting for "[data-testid='canvas-screen-not-found']" to appear
