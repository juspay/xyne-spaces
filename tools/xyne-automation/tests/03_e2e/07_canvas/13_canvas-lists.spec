# Canvas Lists, Search and Starring
> CV-112–114, 126, the row menu's Duplicate and Open in new tab, and the list header's
> Shared by person, search scope, Label filter, only-archived option and panel toggle.
> Each scenario finds its own canvases by their unique titles.
> The Shared by menu lists only the first 25 active users in the workspace (not just the people
> who shared), so the Shared by scenario searches the sharer's name before picking them.

## CV-112 The Mine, Shared and All filters show the right canvases
* Using browser
* Logging in user "user-15" on temp browser "sharer-browser-112"
* Ensuring user "user-14" is logged in
* switching to temp browser "sharer-browser-112"
* creating canvas "canvas-112-shared" via API for user "user-15"
* sharing canvas "canvas-112-shared" of user "user-15" with user "user-14" as "VIEWER"
* Switching to main browser
* creating canvas "canvas-112-mine" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* waiting for text "user:user-14.canvases.canvas-112-mine.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-15.canvases.canvas-112-shared.title" is not visible in "[data-testid='canvas-list']"
* clicking on "[data-testid='canvas-filter-shared']"
* clicking on "[data-testid='canvas-shared-by-anyone']"
* waiting for text "user:user-15.canvases.canvas-112-shared.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-14.canvases.canvas-112-mine.title" is not visible in "[data-testid='canvas-list']"
* clicking on "[data-testid='canvas-filter-all']"
* waiting for text "user:user-14.canvases.canvas-112-mine.title" to appear in "[data-testid='canvas-list']"
* waiting for text "user:user-15.canvases.canvas-112-shared.title" to appear in "[data-testid='canvas-list']"

## CV-113 Searching the list finds only canvases the user can open
* Using browser
* Logging in user "user-17" on temp browser "outsider-browser-113"
* switching to temp browser "outsider-browser-113"
* creating canvas "canvas-113-private" via API for user "user-17"
* Switching to main browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-113" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-all']"
* typing "user:user-14.canvases.canvas-113.title" key by key in "input[placeholder='Search canvases']"
* waiting for text "user:user-14.canvases.canvas-113.title" to appear in "[data-testid='canvas-list']"
* clearing text in "input[placeholder='Search canvases']"
* typing "user:user-17.canvases.canvas-113-private.title" key by key in "input[placeholder='Search canvases']"
* waiting for text "No canvases found" to appear in "[data-testid='canvas-list']"

## CV-126 A canvas can be starred and unstarred from the list
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-126" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* hovering over "[data-testid^='canvas-item-'][aria-label='{}']" filled with "user:user-14.canvases.canvas-126.title"
* clicking on "button[aria-label='More actions for {}']" filled with "user:user-14.canvases.canvas-126.title"
* clicking on "[role='menuitem']:has-text('Star')"
* waiting for text "Added to starred" to appear in "body"
* hovering over "[data-testid^='canvas-item-'][aria-label='{}']" filled with "user:user-14.canvases.canvas-126.title"
* clicking on "button[aria-label='More actions for {}']" filled with "user:user-14.canvases.canvas-126.title"
* clicking on "[role='menuitem']:has-text('Unstar')"
* waiting for text "Removed from starred" to appear in "body"

## CV-114 Scrolling the list loads the next page of canvases
* Using browser
* Ensuring user "user-17" is logged in
* creating "30" canvases via API for user "user-17"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* waiting for text "user:user-17.canvases.canvas-bulk-30.title" to appear in "[data-testid='canvas-list']"
* scrolling "[data-testid='canvas-list'] [data-virtuoso-scroller='true']" until text "user:user-17.canvases.canvas-bulk-1.title" appears

## Duplicating a canvas from the list makes a copy and opens it
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-dup" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* hovering over "[data-testid^='canvas-item-'][aria-label='{}']" filled with "user:user-14.canvases.canvas-dup.title"
* clicking on "button[aria-label='More actions for {}']" filled with "user:user-14.canvases.canvas-dup.title"
* clicking on "[role='menuitem']:has-text('Duplicate')"
* waiting for text "Canvas duplicated successfully." to appear in "body"
* clicking on "[data-testid^='canvas-item-'][aria-label='{} (Copy)']" filled with "user:user-14.canvases.canvas-dup.title"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear

## Opening a canvas in a new tab from the list
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-newtab" via API for user "user-14"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* hovering over "[data-testid^='canvas-item-'][aria-label='{}']" filled with "user:user-14.canvases.canvas-newtab.title"
* clicking on "button[aria-label='More actions for {}']" filled with "user:user-14.canvases.canvas-newtab.title"
* clicking on "[role='menuitem']:has-text('Open in new tab')" opens a new tab with a url containing "user:user-14.canvases.canvas-newtab.id"

## The Shared by filter can show one person's canvases
* Using browser
* Logging in user "user-15" on temp browser "sharer-browser-201"
* Logging in user "user-16" on temp browser "sharer-browser-202"
* Ensuring user "user-17" is logged in
* switching to temp browser "sharer-browser-201"
* creating canvas "canvas-from-15" via API for user "user-15"
* sharing canvas "canvas-from-15" of user "user-15" with user "user-17" as "VIEWER"
* switching to temp browser "sharer-browser-202"
* creating canvas "canvas-from-16" via API for user "user-16"
* sharing canvas "canvas-from-16" of user "user-16" with user "user-17" as "VIEWER"
* Switching to main browser
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-shared']"
* typing "user:user-15.name" in "[data-testid='canvas-shared-by-search']"
* clicking on "[data-testid='canvas-shared-by-user-{}']" filled with "user:user-15.id"
* waiting for text "user:user-15.canvases.canvas-from-15.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-16.canvases.canvas-from-16.title" is not visible in "[data-testid='canvas-list']"

## The search scope separates canvases shared directly from those shared via a channel
* Using browser
* Logging in user "user-17" on temp browser "member-browser-203"
* Logging in user "user-15" on temp browser "sharer-browser-203"
* Ensuring user "user-14" is logged in
* Creating channel "channel-scope" for user "user-14" in project "project-1"
* Adding user "user-17" to the open channel
* creating canvas "canvas-via-channel" via API for user "user-14" in channel "channel-scope"
* switching to temp browser "sharer-browser-203"
* creating canvas "canvas-direct" via API for user "user-15"
* sharing canvas "canvas-direct" of user "user-15" with user "user-17" as "VIEWER"
* switching to temp browser "member-browser-203"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-all']"
* clicking on "[data-testid='canvas-search-scope-trigger']"
* clicking on "[data-testid='canvas-search-scope-direct']"
* waiting for "[data-testid='canvas-search-scope-direct']" to disappear
* waiting for text "user:user-15.canvases.canvas-direct.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-14.canvases.canvas-via-channel.title" is not visible in "[data-testid='canvas-list']"
* clicking on "[data-testid='canvas-search-scope-trigger']"
* clicking on "[data-testid='canvas-search-scope-via-channel']"
* clicking on "[data-testid='canvas-search-scope-all-channels']"
* waiting for "[data-testid='canvas-search-scope-all-channels']" to disappear
* waiting for text "user:user-14.canvases.canvas-via-channel.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-15.canvases.canvas-direct.title" is not visible in "[data-testid='canvas-list']"

## The Label filter shows only canvases with that label
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-labelled" via API for user "user-14"
* creating canvas "canvas-unlabelled" via API for user "user-14"
* adding label "List filter label" to canvas "canvas-labelled" of user "user-14" through the API
* verifying response status is "200"
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* clicking on "[data-testid='canvas-label-filter']"
* clicking on "[role='menuitem']:has-text('List filter label')"
* waiting for text "user:user-14.canvases.canvas-labelled.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-14.canvases.canvas-unlabelled.title" is not visible in "[data-testid='canvas-list']"

## The only-archived option shows archived canvases only
* Using browser
* Ensuring user "user-14" is logged in
* creating canvas "canvas-archived-listed" via API for user "user-14"
* creating canvas "canvas-active-listed" via API for user "user-14"
* sending sync mutation "canvas.archiveCanvas" with args "canvasId=user:user-14.canvases.canvas-archived-listed.id"
* verifying sync mutation succeeded
* navigating via sidebar to "my-canvas"
* clicking on "[data-testid='canvas-filter-created-by-me']"
* clicking on "[data-testid='canvas-list-options']"
* clicking on "#only-archived-canvases"
* pressing "Escape"
* waiting for text "user:user-14.canvases.canvas-archived-listed.title" to appear in "[data-testid='canvas-list']"
* verifying text containing "user:user-14.canvases.canvas-active-listed.title" is not visible in "[data-testid='canvas-list']"

## The canvases panel can be hidden and shown again
* Using browser
* Ensuring user "user-14" is logged in
* navigating via sidebar to "my-canvas"
* waiting for "[data-testid='canvas-list']" to appear
* clicking on "button[aria-label='Hide canvases panel']"
* waiting for "[data-testid='canvas-list']" to disappear
* clicking on "button[aria-label='Show canvases panel']"
* waiting for "[data-testid='canvas-list']" to appear
