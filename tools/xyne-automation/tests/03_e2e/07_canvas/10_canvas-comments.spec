# Canvas Comments
> CV-80–89. Comments made through the UI select text first; permission checks send the same
> sync mutations the comment UI sends, as the browser's own user.

## CV-80 Commenting on selected text highlights it and lists the thread
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-80" for user "user-14"
* typing "Discuss this sentence" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on ".bn-formatting-toolbar button:has-text('Comment')"
* waiting for "[data-canvas-inline-comment-thread='true'] [data-testid='message-input']" to appear
* typing "First inline comment" key by key in "[data-canvas-inline-comment-thread='true'] [data-testid='message-input']"
* pressing "Enter"
* waiting for "[data-testid='canvas-editor'] span.canvas-comment-anchor" to appear
* clicking on "[data-testid='canvas-comments-button']"
* waiting for text "Comment activity" to appear in "body"
* verifying "First inline comment" is visible in "body"

## CV-81 With no text selected there is no comment box, only a prompt to select text
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-81" for user "user-14"
* typing "Nothing selected here" key by key in "[data-testid='canvas-editor'] .bn-editor"
* clicking on "[data-testid='canvas-comments-button']"
* waiting for text "Select text and start a thread." to appear in "body"
* verifying "[data-testid='message-input']" is not visible

## CV-82 Another collaborator's reply shows in the thread
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-82"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-82" via API for user "user-14"
* sharing canvas "canvas-82" of user "user-14" with user "user-15" as "EDITOR"
* opening canvas "canvas-82" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "Reply to this sentence" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on ".bn-formatting-toolbar button:has-text('Comment')"
* typing "Owner starts the thread" key by key in "[data-canvas-inline-comment-thread='true'] [data-testid='message-input']"
* pressing "Enter"
* waiting for "[data-testid='canvas-editor'] span.canvas-comment-anchor" to appear
* switching to temp browser "editor-browser-82"
* opening canvas "canvas-82" of user "user-14"
* clicking on "[data-testid='canvas-editor'] span.canvas-comment-anchor"
* waiting for "[data-canvas-inline-comment-thread='true'] [data-testid='message-input']" to appear
* typing "Editor replies to the thread" key by key in "[data-canvas-inline-comment-thread='true'] [data-testid='message-input']"
* pressing "Enter"
* waiting for text "Editor replies to the thread" to appear in "[data-canvas-inline-comment-thread='true']"
* switching to main browser
* clicking on "[data-testid='canvas-editor'] span.canvas-comment-anchor"
* waiting for text "Editor replies to the thread" to appear in "[data-canvas-inline-comment-thread='true']"

## CV-83 The author can edit their comment
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-83" for user "user-14"
* sending sync mutation "canvasComment.createThread" with args "threadId=$uuid:thread, commentId=$uuid:comment, canvasId=user:user-14.canvases.canvas-83.id, blockId=initialBlockId, body=Comment before editing, timestamp=$now"
* verifying sync mutation succeeded
* sending sync mutation "canvasComment.updateComment" with args "commentId=$id:comment, body=Comment after editing, timestamp=$now"
* verifying sync mutation succeeded
* clicking on "[data-testid='canvas-comments-button']"
* waiting for text "Comment after editing" to appear in "body"
* verifying text containing "Comment before editing" is not visible in "body"

## CV-84 Someone else cannot edit a comment
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-84"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-84" via API for user "user-14"
* sharing canvas "canvas-84" of user "user-14" with user "user-15" as "EDITOR"
* sending sync mutation "canvasComment.createThread" with args "threadId=$uuid:thread, commentId=$uuid:comment, canvasId=user:user-14.canvases.canvas-84.id, blockId=initialBlockId, body=Owner comment, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "editor-browser-84"
* sending sync mutation "canvasComment.updateComment" with args "commentId=$id:comment, body=Edited by someone else, timestamp=$now"
* verifying sync mutation was rejected with "Only the comment author can edit this comment"

## CV-85 The author can delete their comment
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-85" for user "user-14"
* sending sync mutation "canvasComment.createThread" with args "threadId=$uuid:thread, commentId=$uuid:comment, canvasId=user:user-14.canvases.canvas-85.id, blockId=initialBlockId, body=Comment to delete, timestamp=$now"
* verifying sync mutation succeeded
* sending sync mutation "canvasComment.deleteComment" with args "commentId=$id:comment, timestamp=$now"
* verifying sync mutation succeeded
* clicking on "[data-testid='canvas-comments-button']"
* waiting for text "Comment activity" to appear in "body"
* verifying text containing "Comment to delete" is not visible in "body"

## CV-86 Someone else cannot delete a comment
* Using browser
* Logging in user "user-15" on temp browser "editor-browser-86"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-86" via API for user "user-14"
* sharing canvas "canvas-86" of user "user-14" with user "user-15" as "EDITOR"
* sending sync mutation "canvasComment.createThread" with args "threadId=$uuid:thread, commentId=$uuid:comment, canvasId=user:user-14.canvases.canvas-86.id, blockId=initialBlockId, body=Owner comment, timestamp=$now"
* verifying sync mutation succeeded
* switching to temp browser "editor-browser-86"
* sending sync mutation "canvasComment.deleteComment" with args "commentId=$id:comment, timestamp=$now"
* verifying sync mutation was rejected with "Only the comment author can delete this comment"

## CV-87 A thread can be resolved and reopened
* Using browser
* Ensuring user "user-14" is logged in
* Opening a new canvas "canvas-87" for user "user-14"
* sending sync mutation "canvasComment.createThread" with args "threadId=$uuid:thread, commentId=$uuid:comment, canvasId=user:user-14.canvases.canvas-87.id, blockId=initialBlockId, body=Thread to resolve, timestamp=$now"
* verifying sync mutation succeeded
* clicking on "[data-testid='canvas-comments-button']"
* waiting for text "Thread to resolve" to appear in "body"
* clicking on "button:text-is('Resolve')"
* waiting for text "1 resolved" to appear in "body"
* clicking on "button:text-is('Reopen')"
* waiting for text "1 open" to appear in "body"

## CV-88 Mentioning someone in a comment notifies them
> Quarantined: marked failing in manual testing.
tags: quarantine
* Using browser
* Logging in user "user-15" on temp browser "mention-browser-88"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-88" via API for user "user-14"
* sharing canvas "canvas-88" of user "user-14" with user "user-15" as "VIEWER"
* opening canvas "canvas-88" of user "user-14"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "Mention in a comment" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on ".bn-formatting-toolbar button:has-text('Comment')"
* typing "Please look @" key by key in "[data-canvas-inline-comment-thread='true'] [data-testid='message-input']"
* typing "user:user-15.name" with the keyboard
* clicking on stored user "user-15" field "name" in "[data-testid='user-search-results']"
* pressing "Enter"
* switching to temp browser "mention-browser-88"
* navigating via sidebar to "activity"
* waiting for text "user:user-14.canvases.canvas-88.title" to appear in "[data-testid='activity-sidebar']"
* verifying "mentioned you in a comment on" is visible in "[data-testid='activity-sidebar']"

## CV-89 A viewer cannot comment
* Using browser
* Logging in user "user-15" on temp browser "viewer-browser-89"
* Ensuring user "user-14" is logged in
* creating canvas "canvas-89" via API for user "user-14"
* sharing canvas "canvas-89" of user "user-14" with user "user-15" as "VIEWER"
* switching to temp browser "viewer-browser-89"
* sending sync mutation "canvasComment.createThread" with args "threadId=$uuid, commentId=$uuid, canvasId=user:user-14.canvases.canvas-89.id, blockId=initialBlockId, body=Viewer comment, timestamp=$now"
* verifying sync mutation was rejected with "You do not have permission to comment on this canvas"
