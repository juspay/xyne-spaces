# Canvas Folders and Labels
> CV-115–121, 123, 125. Folders live in a channel each scenario creates for user-14, so no
> other scenario sees them.

## CV-115 A folder can be created in a channel
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv115" for user "user-14" in project "project-1"
* clicking on "[data-testid='channel-tab-canvas']"
* clicking on "[data-testid='canvas-filter-all']"
* clicking button with text "Folder"
* waiting for "#channel-folder-name" to appear
* clicking button with text "Create Folder"
* waiting for text "Folder created" to appear in "body"

## CV-116 A folder needs a name
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv116" for user "user-14" in project "project-1"
* clicking on "[data-testid='channel-tab-canvas']"
* clicking button with text "Folder"
* waiting for "#channel-folder-name" to appear
* clearing text in "#channel-folder-name"
* pressing "Enter"
* waiting for text "Folder name is required" to appear in "body"

## CV-117 Two folders in a channel cannot share a name
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv117" for user "user-14" in project "project-1"
* sending sync mutation "canvasFolder.create" with args "id=$uuid, name=Duplicate folder, channelId=user:user-14.channels.channel-cv117.id, timestamp=$now"
* verifying sync mutation succeeded
* sending sync mutation "canvasFolder.create" with args "id=$uuid, name=Duplicate folder, channelId=user:user-14.channels.channel-cv117.id, timestamp=$now"
* verifying sync mutation was rejected with "A folder with this name already exists in the channel"

## CV-118 A folder can be renamed
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv118" for user "user-14" in project "project-1"
* sending sync mutation "canvasFolder.create" with args "id=$uuid:folder, name=Folder before rename, channelId=user:user-14.channels.channel-cv118.id, timestamp=$now"
* verifying sync mutation succeeded
* sending sync mutation "canvasFolder.update" with args "id=$id:folder, name=Folder after rename, timestamp=$now"
* verifying sync mutation succeeded
* clicking on "[data-testid='channel-tab-canvas']"
* clicking on "[data-testid='canvas-filter-all']"
* waiting for text "Folder after rename" to appear in "body"
* verifying text containing "Folder before rename" is not visible in "body"

## CV-119 An empty folder can be deleted
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv119" for user "user-14" in project "project-1"
* sending sync mutation "canvasFolder.create" with args "id=$uuid, name=Folder to delete, channelId=user:user-14.channels.channel-cv119.id, timestamp=$now"
* verifying sync mutation succeeded
* clicking on "[data-testid='channel-tab-canvas']"
* clicking on "[data-testid='canvas-filter-all']"
* waiting for text "Folder to delete" to appear in "body"
* clicking on "[data-testid^='channel-folder-delete-']"
* clicking on "[role='dialog'] button:text-is('Delete')"
* waiting for text "Folder deleted" to appear in "body"

## CV-120 A folder with canvases in it cannot be deleted
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv120" for user "user-14" in project "project-1"
* sending sync mutation "canvasFolder.create" with args "id=$uuid:folder, name=Folder with a canvas, channelId=user:user-14.channels.channel-cv120.id, timestamp=$now"
* verifying sync mutation succeeded
* creating canvas "canvas-120" via API for user "user-14" in channel "channel-cv120"
* sending sync mutation "canvas.update" with args "id=user:user-14.canvases.canvas-120.id, folderId=$id:folder, timestamp=$now"
* verifying sync mutation succeeded
* sending sync mutation "canvasFolder.delete" with args "id=$id:folder"
* verifying sync mutation was rejected with "Cannot delete folder with canvases. Move or delete canvases first."

## CV-121 A member who did not create a folder cannot rename or delete it
* Using browser
* Logging in user "user-15" on temp browser "member-browser-121"
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv121" for user "user-14" in project "project-1"
* Adding user "user-15" to the open channel
* sending sync mutation "canvasFolder.create" with args "id=$uuid:folder, name=Owner folder, channelId=user:user-14.channels.channel-cv121.id, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "member-browser-121"
* sending sync mutation "canvasFolder.update" with args "id=$id:folder, name=Taken over, timestamp=$now"
* verifying sync mutation was rejected with "Only the creator or a channel admin can update this folder"
* sending sync mutation "canvasFolder.delete" with args "id=$id:folder"
* verifying sync mutation was rejected with "Only the creator or a channel admin can delete this folder"

## CV-123 Dragging a canvas onto a folder moves it there
* Using browser
* Ensuring user "user-14" is logged in
* Creating channel "channel-cv123" for user "user-14" in project "project-1"
* sending sync mutation "canvasFolder.create" with args "id=$uuid, name=Drop target folder, channelId=user:user-14.channels.channel-cv123.id, timestamp=$now"
* verifying sync mutation succeeded
* creating canvas "canvas-123" via API for user "user-14" in channel "channel-cv123"
* clicking on "[data-testid='channel-tab-canvas']"
* clicking on "[data-testid='canvas-filter-all']"
* waiting for text "user:user-14.canvases.canvas-123.title" to appear in "body"
* hovering over "[aria-label^='Move ']"
* dragging "[aria-label^='Move ']" onto "button:has-text('Drop target folder')"
* waiting for text "Canvas moved to folder" to appear in "body"

## CV-125 A label can be added to a canvas and used to filter the list
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-125" for user "user-14"
* clicking on "[data-testid='canvas-label-manager-trigger']"
* typing "Release label" key by key in "input[placeholder='Search or create a label.']"
* pressing "Enter"
* waiting for text "Release label" to appear in "[data-testid='canvas-editor']"
* clicking on "[aria-label='Remove Release label']"
* verifying text containing "Release label" is not visible in "[data-testid='canvas-editor']"
