# Canvas Real-time Collaboration
> CV-40, 42. Two people edit the same canvas at once from separate browsers.

## CV-40 An edit shows up for another editor without reloading
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-40"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-40" via API for user "user-14"
* sharing canvas "canvas-40" of user "user-14" with user "user-15" as "EDITOR"
* switching to temp browser "editor-browser-40"
* opening canvas "canvas-40" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* switching to main browser
* opening canvas "canvas-40" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "user:user-14.canvases.canvas-40.title" key by key in "[data-testid='canvas-editor'] .bn-editor"
* switching to temp browser "editor-browser-40"
* waiting for text "user:user-14.canvases.canvas-40.title" to appear in "[data-testid='canvas-editor'] .bn-editor"

## CV-42 Edits made at the same time by two people are both kept
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-42"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-42" via API for user "user-14"
* sharing canvas "canvas-42" of user "user-14" with user "user-15" as "EDITOR"
* opening canvas "canvas-42" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* switching to temp browser "editor-browser-42"
* opening canvas "canvas-42" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "Paragraph from the editor" key by key in "[data-testid='canvas-editor'] .bn-editor"
* switching to main browser
* typing "Paragraph from the owner" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* waiting for text "Paragraph from the editor" to appear in "[data-testid='canvas-editor'] .bn-editor"
* opening canvas "canvas-42" of user "user-14"
* waiting for text "Paragraph from the owner" to appear in "[data-testid='canvas-editor'] .bn-editor"
* waiting for text "Paragraph from the editor" to appear in "[data-testid='canvas-editor'] .bn-editor"
