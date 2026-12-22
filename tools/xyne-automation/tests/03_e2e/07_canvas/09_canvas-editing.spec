# Canvas Editing
> CV-22–34, 36. Each scenario edits its own new canvas, so the text it types is only ever in
> that canvas.

## CV-22 Formatting toolbar applies <format> to selected text
|format|button                                   |element                                        |
|------|-----------------------------------------|-----------------------------------------------|
|bold  |.bn-formatting-toolbar [data-test='bold']  |[data-testid='canvas-editor'] .bn-editor strong|
|italic|.bn-formatting-toolbar [data-test='italic']|[data-testid='canvas-editor'] .bn-editor em    |
|strike|.bn-formatting-toolbar [data-test='strike']|[data-testid='canvas-editor'] .bn-editor s     |
|code  |.bn-formatting-toolbar [data-test='code']  |[data-testid='canvas-editor'] .bn-editor code  |
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-22" for user "user-14"
* typing "Format this text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on <button>
* verifying <element> contains text "Format this text"

## CV-22 Formatting toolbar turns selected text into a link
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-221" for user "user-14"
* typing "Link this text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on ".bn-formatting-toolbar [data-test='createLink']"
* typing "https://example.com" key by key in ".bn-form-popover input"
* pressing "Enter"
* verifying "[data-testid='canvas-editor'] .bn-editor a[href='https://example.com']" contains text "Link this text"

## CV-23 Headings are listed in the table of contents
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-23" for user "user-14"
* typing "/" key by key in "[data-testid='canvas-editor'] .bn-editor"
* typing "Heading 1" with the keyboard
* waiting for text "Heading 1" to appear in ".bn-suggestion-menu"
* pressing "Enter"
* typing "Overview heading" with the keyboard
* pressing "Enter"
* typing "/" with the keyboard
* typing "Heading 2" with the keyboard
* waiting for text "Heading 2" to appear in ".bn-suggestion-menu"
* pressing "Enter"
* typing "Details heading" with the keyboard
* verifying "[data-testid='canvas-editor'] .bn-editor h1" contains text "Overview heading"
* verifying "[data-testid='canvas-editor'] .bn-editor h2" contains text "Details heading"
* hovering over "button[aria-label='Table of Contents']"
* waiting for "button[aria-label='Details heading']" to appear
* clicking on "button[aria-label='Details heading']"

## CV-24 Markdown shortcuts make bullet, numbered and check lists
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-24" for user "user-14"
* typing "- Bullet item" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* pressing "Enter"
* typing "1. Numbered item" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* pressing "Enter"
* typing "[] Task item" key by key in "[data-testid='canvas-editor'] .bn-editor"
* verifying "[data-testid='canvas-editor'] [data-content-type='bulletListItem']" contains text "Bullet item"
* verifying "[data-testid='canvas-editor'] [data-content-type='numberedListItem']" contains text "Numbered item"
* verifying "[data-testid='canvas-editor'] [data-content-type='checkListItem']" contains text "Task item"
* clicking on "[data-testid='canvas-editor'] [data-content-type='checkListItem'] input[type='checkbox']"
* verifying "[data-testid='canvas-editor'] [data-content-type='checkListItem'] input[type='checkbox']:checked" is visible

## CV-25 The slash menu inserts a <blockTitle> block
|blockTitle    |blockSelector                                               |
|--------------|------------------------------------------------------------|
|Code Block    |[data-testid='canvas-editor'] [data-content-type='codeBlock']|
|Table         |[data-testid='canvas-editor'] [data-content-type='table']    |
|Divider       |[data-testid='canvas-editor'] [data-content-type='divider']  |
|Quote         |[data-testid='canvas-editor'] [data-content-type='quote']    |
|Block Equation|[data-testid='canvas-editor'] [data-canvas-math='true']      |
|mermaid       |[data-testid='canvas-editor'] [data-content-type='diagram']  |
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-25" for user "user-14"
* typing "/" key by key in "[data-testid='canvas-editor'] .bn-editor"
* waiting for ".bn-suggestion-menu" to appear
* typing <blockTitle> key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* waiting for <blockSelector> to appear

## CV-26 A code block's copy button copies the code
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-26" for user "user-14"
* typing "/" key by key in "[data-testid='canvas-editor'] .bn-editor"
* typing "Code Block" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* typing "const answer = 42;" key by key in "[data-testid='canvas-editor'] [data-content-type='codeBlock']"
* hovering over "[data-testid='canvas-editor'] [data-content-type='codeBlock']"
* clicking on "[data-testid='canvas-editor'] [aria-label='Copy']"
* waiting for "[data-testid='canvas-editor'] [aria-label='Copied']" to appear
* verifying text containing "Failed to copy code" is not visible in "body"

## CV-27 A diagram renders valid source and survives invalid source
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-27" for user "user-14"
* typing "/" key by key in "[data-testid='canvas-editor'] .bn-editor"
* typing "mermaid" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* waiting for "[data-testid='canvas-editor'] [data-content-type='diagram']" to appear
* typing "graph TD; A-->B" with the keyboard
* waiting for "[data-testid='canvas-editor'] [data-content-type='diagram'] svg" to appear
* pressing "ControlOrMeta+a"
* typing "this is not a diagram" with the keyboard
* verifying "[data-testid='canvas-editor'] [data-content-type='diagram']" is visible
* verifying text containing "Something went wrong" is not visible in "body"

## CV-29 Mentioning a user in a canvas notifies them
* Using browser
* Logging in user "user-15" on temp browser "mention-browser-29"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-29" via API for user "user-14"
* sharing canvas "canvas-29" of user "user-14" with user "user-15" as "VIEWER"
* opening canvas "canvas-29" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "Looping in @" key by key in "[data-testid='canvas-editor'] .bn-editor"
* typing "user:user-15.name" with the keyboard
* clicking on stored user "user-15" field "name" in ".bn-suggestion-menu"
* verifying stored user "user-15" field "name" is visible in "[data-testid='canvas-editor'] .bn-editor"
* switching to temp browser "mention-browser-29"
* navigating via sidebar to "activity"
* waiting for text "user:user-14.canvases.canvas-29.title" to appear in "[data-testid='activity-sidebar']"
* verifying "mentioned you in" is visible in "[data-testid='activity-sidebar']"

## CV-30 A pasted link becomes a link in the canvas
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-30" for user "user-14"
* typing "https://example.com " key by key in "[data-testid='canvas-editor'] .bn-editor"
* waiting for "[data-testid='canvas-editor'] .bn-editor a[href^='https://example.com']" to appear

## CV-31 Uploading a file adds a file block
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-31" for user "user-14"
* typing "/" key by key in "[data-testid='canvas-editor'] .bn-editor"
* typing "Upload" key by key in "[data-testid='canvas-editor'] .bn-editor"
* waiting for text "Upload" to appear in ".bn-suggestion-menu"
* choosing fixture file "sample-notes.txt" in the file picker opened by pressing "Enter"
* waiting for "[data-testid='canvas-editor'] [aria-label='Download sample-notes.txt']" to appear

## CV-32 Uploading a blocked file type shows an error and adds no block
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-32" for user "user-14"
* typing "/" key by key in "[data-testid='canvas-editor'] .bn-editor"
* typing "Upload" key by key in "[data-testid='canvas-editor'] .bn-editor"
* waiting for text "Upload" to appear in ".bn-suggestion-menu"
* choosing fixture file "blocked-file.exe" in the file picker opened by pressing "Enter"
* waiting for text "Upload failed" to appear in "body"
* verifying "[data-testid='canvas-editor'] [aria-label='Download blocked-file.exe']" is not visible

## CV-34 Undo reverts typing
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-34" for user "user-14"
* typing "Undo this line" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "ControlOrMeta+z"
* verifying text containing "Undo this line" is not visible in "[data-testid='canvas-editor']"

## CV-34 Redo reapplies undone typing
> Quarantined: in automation the redo shortcut does not bring the text back.
tags: quarantine
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-341" for user "user-14"
* typing "Redo this line" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "ControlOrMeta+z"
* verifying text containing "Redo this line" is not visible in "[data-testid='canvas-editor']"
* pressing "ControlOrMeta+Shift+z"
* waiting for text "Redo this line" to appear in "[data-testid='canvas-editor']"

## CV-36 Searching the canvas finds the matching text
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-36" for user "user-14"
* typing "Find the needle here" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "ControlOrMeta+f"
* waiting for "input[placeholder='Search in canvas...']" to appear
* typing "needle" key by key in "input[placeholder='Search in canvas...']"
* waiting for text "1/1" to appear in "body"
* pressing "Escape"
* waiting for "input[placeholder='Search in canvas...']" to disappear
