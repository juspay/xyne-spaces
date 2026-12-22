# Canvas Create and Open
> CV-03, 05–13. Canvases are owned by user-14 unless a scenario needs a baseline channel.

## CV-03 Creating a standalone canvas from My Canvas lists it there
* Using browser
* Ensuring user "user-14" is logged in
* navigating via sidebar to "my-canvas"
* clicking on "button[aria-label='New Canvas']"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* storing the open canvas as "canvas-03" for user "user-14"
* clearing text in "[data-testid='canvas-title-input']"
* typing stored user "user-14" field "canvases.canvas-03.title" in "[data-testid='canvas-title-input']"
* clicking on "[data-testid='canvas-editor']"
* waiting for text "user:user-14.canvases.canvas-03.title" to appear in "[data-testid='canvas-list']"

## CV-05 A renamed title is kept after reopening the canvas
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-05" via API for user "user-14"
* opening canvas "canvas-05" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* generating a new title for canvas "canvas-05" of user "user-14"
* clearing text in "[data-testid='canvas-title-input']"
* typing stored user "user-14" field "canvases.canvas-05.title" in "[data-testid='canvas-title-input']"
* clicking on "[data-testid='canvas-editor']"
* waiting for text "user:user-14.canvases.canvas-05.title" to appear in "[data-testid='canvas-list']"
* opening canvas "canvas-05" of user "user-14"
* verifying the title input shows the title of canvas "canvas-05" of user "user-14"

## CV-06 Clearing the title falls back to the placeholder
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-06" via API for user "user-14"
* opening canvas "canvas-06" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* clearing text in "[data-testid='canvas-title-input']"
* clicking on "[data-testid='canvas-editor']"
* opening canvas "canvas-06" of user "user-14"
* waiting for "[data-testid='canvas-title-input'][placeholder='Untitled Canvas']" to appear
* verifying "[data-testid='canvas-editor']" is visible

## CV-07 Creating a canvas inside a channel folder
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv07" for user "user-14" in project "project-1"
* clicking on "[data-testid='channel-tab-canvas']"
* clicking on "[data-testid='canvas-filter-all']"
* clicking button with text "Folder"
* waiting for "#channel-folder-name" to appear
* clicking button with text "Create Folder"
* waiting for text "Folder created" to appear in "body"
* clicking on "[data-testid^='channel-folder-create-canvas-']"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear

## CV-08 A canvas cannot be created in an archived channel
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv08" for user "user-14" in project "project-1"
* sending sync mutation "channel.archiveChannel" with args "channelId=user:user-14.channels.channel-cv08.id"
* verifying sync mutation succeeded
* sending sync mutation "canvas.create" with args "id=$uuid, title=Blocked canvas, participantId=$uuid, timestamp=$now, channelId=user:user-14.channels.channel-cv08.id"
* verifying sync mutation was rejected with "Channel is archived|cannot create canvases in archived channel"

## CV-09 Someone outside a private channel cannot create a canvas in it
* Using browser
* Logging in user "user-17" on temp browser "outsider-browser-9"
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv09" for user "user-14" in project "project-1"
* switching to temp browser "outsider-browser-9"
* sending sync mutation "canvas.create" with args "id=$uuid, title=Outsider canvas, participantId=$uuid, timestamp=$now, channelId=user:user-14.channels.channel-cv09.id"
* verifying sync mutation was rejected with "must be a channel member|Channel not found"

## CV-10 A canvas opens from its channel deep link
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-10" via API for user "admin-1" in channel "channel-1"
* opening canvas "canvas-10" of user "admin-1" as "channel tab"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* verifying the title input shows the title of canvas "canvas-10" of user "admin-1"

## CV-11 A canvas id that does not exist shows the not-found screen
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Ensuring user "user-14" is logged in
* opening a canvas that does not exist for user "user-14"
* waiting for "[data-testid='canvas-screen-not-found']" to appear
* verifying "Canvas Not Found" is visible in "[data-testid='canvas-screen-not-found']"

## CV-12 A canvas opens on its own in a pop-out window
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-12" via API for user "admin-1" in channel "channel-1"
* opening canvas "canvas-12" of user "admin-1" as "new window"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* verifying the title input shows the title of canvas "canvas-12" of user "admin-1"

## CV-13 Closing a canvas opened beside the channel returns to the conversation
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-13" via API for user "admin-1" in channel "channel-1"
* opening canvas "canvas-13" of user "admin-1" as "side panel"
* waiting for "[data-testid='canvas-close-button']" to appear
* clicking on "[data-testid='canvas-close-button']"
* waiting for "[data-testid='canvas-close-button']" to disappear
* verifying "[data-testid='message-input']" is visible
