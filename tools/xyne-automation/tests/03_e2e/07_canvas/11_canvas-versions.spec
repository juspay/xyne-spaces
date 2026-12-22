# Canvas Version History
> CV-100–104. There is no save button: a version is saved when the editor loses focus, here
> by clicking the canvas header.

## CV-100 Editing and leaving the editor saves a version
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-100" for user "user-14"
* typing "First draft text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* Saving a version and opening version history
* verifying text containing "No saved versions yet" is not visible in "body"

## CV-101 A version can be renamed
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-101" for user "user-14"
* typing "Text worth naming" key by key in "[data-testid='canvas-editor'] .bn-editor"
* Saving a version and opening version history
* clicking on "[aria-label='Version actions']"
* clicking on "[role='menuitem']:has-text('Rename')"
* clearing text in "input[placeholder='Version name']"
* typing "Named milestone" in "input[placeholder='Version name']"
* clicking on "[role='dialog'] button:text-is('Save')"
* waiting for text "Version renamed" to appear in "body"
* waiting for text "Named milestone" to appear in "body"

## CV-102 Opening a version shows its difference from the current canvas
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-102" for user "user-14"
* typing "Text in the saved version" key by key in "[data-testid='canvas-editor'] .bn-editor"
* clicking on "[data-testid='canvas-header']"
* typing " and text added later" key by key in "[data-testid='canvas-editor'] .bn-editor"
* Saving a version and opening version history
* clicking on ":nth-match(button[data-track-name='Preview_Canvas_Version'], 2)"
* waiting for text "Viewing version from" to appear in "body"
* clicking on "button:text-is('Diff')"
* waiting for text "Diff with current canvas" to appear in "body"

## CV-103 Restoring an older version brings its content back
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-103" for user "user-14"
* typing "Original text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* clicking on "[data-testid='canvas-header']"
* typing " with extra text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* Saving a version and opening version history
* clicking on ":nth-match([aria-label='Version actions'], 2)"
* clicking on "[role='menuitem']:has-text('Restore')"
* waiting for text "Version restored" to appear in "body"
* verifying text containing "with extra text" is not visible in "[data-testid='canvas-editor'] .bn-editor"

## CV-104 A viewer can see versions but cannot restore or rename them
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-104"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-104" via API for user "user-14"
* sharing canvas "canvas-104" of user "user-14" with user "user-15" as "VIEWER"
* opening canvas "canvas-104" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "Versioned by the owner" key by key in "[data-testid='canvas-editor'] .bn-editor"
* Saving a version and opening version history
* switching to temp browser "viewer-browser-104"
* opening canvas "canvas-104" of user "user-14"
* waiting for "[data-testid='canvas-editor'].read-only-canvas" to appear
* clicking on "[data-testid='canvas-more-menu-button']"
* clicking on "[data-testid='canvas-version-history-item']"
* waiting for "button[data-track-name='Preview_Canvas_Version']" to appear
* verifying "[aria-label='Version actions']" is not visible
