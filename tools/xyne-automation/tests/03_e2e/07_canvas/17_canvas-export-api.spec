# Canvas Export, Details and API Checks
> CV-150, 152, 154, 161, 163, 164. API checks call the canvas endpoints as the browser's own
> user.

## CV-150 Exporting a canvas as Markdown starts a download
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-150" for user "user-14"
* typing "Exported text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* clicking on "[data-testid='canvas-more-menu-button']"
* clicking on "[data-testid='canvas-export-button']"
* clicking on "[data-testid='canvas-export-markdown']"
* waiting for text "Markdown download started" to appear in "body"

## CV-152 An editor can read and write canvas Markdown, a viewer can only read it
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-152"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-152" via API for user "user-14"
* sharing canvas "canvas-152" of user "user-14" with user "user-15" as "VIEWER"
* updating the markdown of canvas "canvas-152" of user "user-14" to "Written by the owner"
* verifying response status is "200"
* requesting the markdown of canvas "canvas-152" of user "user-14"
* verifying response status is "200"
* switching to temp browser "viewer-browser-152"
* requesting the markdown of canvas "canvas-152" of user "user-14"
* verifying response status is "200"
* updating the markdown of canvas "canvas-152" of user "user-14" to "Written by a viewer"
* verifying response status is "403"

## CV-154 The details popover shows who created the canvas and when
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-154" for user "user-14"
* clicking on "[data-testid='canvas-details-button']"
* waiting for "[data-testid='canvas-details-popover']" to appear
* verifying "Created by:" is visible in "[data-testid='canvas-details-popover']"
* verifying "Created on:" is visible in "[data-testid='canvas-details-popover']"
* verifying stored user "user-14" field "name" is visible in "[data-testid='canvas-details-popover']"

## CV-161 Edits from a removed participant's open session are not kept
> Quarantined: needs confirmation that an open editor session is cut off on removal.
tags: quarantine
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-161"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-161" via API for user "user-14"
* sharing canvas "canvas-161" of user "user-14" with user "user-15" as "EDITOR"
* switching to temp browser "editor-browser-161"
* opening canvas "canvas-161" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* switching to main browser
* sending sync mutation "canvas.removeParticipant" with args "canvasId=user:user-14.canvases.canvas-161.id, userId=user:user-15.id"
* verifying sync mutation succeeded
* switching to temp browser "editor-browser-161"
* typing "Typed after removal" key by key in "[data-testid='canvas-editor'] .bn-editor"
* switching to main browser
* opening canvas "canvas-161" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* waiting for "5" seconds
* verifying text containing "Typed after removal" is not visible in "[data-testid='canvas-editor']"

## CV-163 A user from another workspace cannot label the canvas
* Using browser
* Logging in user "user-18" on temp browser "secondary-browser-163"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-163" via API for user "user-14"
* switching to temp browser "secondary-browser-163"
* adding label "Foreign label" to canvas "canvas-163" of user "user-14" through the API
* verifying response status is "404"

## CV-164 The upload endpoint rejects a blocked file type
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-164" via API for user "user-14"
* uploading fixture file "sample-notes.txt" to canvas "canvas-164" of user "user-14" through the API
* verifying response status is "200"
* uploading fixture file "blocked-file.exe" to canvas "canvas-164" of user "user-14" through the API
* verifying response status is "400"
