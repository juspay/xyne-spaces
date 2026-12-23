# Tickets from Canvas Text
> CV-140, 141, 143, 146, 148. Canvases are in channel-1 so their tickets have a channel;
> each scenario selects its canvas's unique title, so the ticket it makes is its own.

## CV-140 Selected text becomes a ticket and is styled as a ticket link
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-140" via API for user "admin-1" in channel "channel-1"
* Creating a ticket from the text of canvas "canvas-140" for user "admin-1"
* waiting for text "user:admin-1.canvases.canvas-140.title" to appear in "[data-testid='canvas-editor'] .canvas-ticket-anchor"

## CV-141 Selected text can be linked to an existing ticket
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-141" via API for user "admin-1" in channel "channel-1"
* Creating a ticket from the text of canvas "canvas-141" for user "admin-1"
* Opening a new canvas "canvas-141-link" for user "admin-1"
* typing "Linked to the ticket" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on ".bn-formatting-toolbar button:has-text('Ticket')"
* clicking on "[role='menuitem']:has-text('Link existing ticket')"
* typing "user:admin-1.canvases.canvas-141.title" key by key in "input[placeholder='Search by ticket ID or title']"
* clicking on "[role='dialog'] button:has-text('{}')" filled with "user:admin-1.canvases.canvas-141.title"
* waiting for "[data-testid='canvas-editor'] .canvas-ticket-anchor" to appear

## CV-143 A selection across blocks cannot become a ticket
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-143" via API for user "admin-1" in channel "channel-1"
* opening canvas "canvas-143" of user "admin-1"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "First block text" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Enter"
* typing "Second block text" with the keyboard
* pressing "ControlOrMeta+a"
* clicking on ".bn-formatting-toolbar button:has-text('Ticket')"
* clicking on "[role='menuitem']:has-text('Create new ticket')"
* waiting for text "Select text within a single block to use with a ticket" to appear in "body"

## CV-146 Code-formatted text cannot become a ticket
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-146" via API for user "admin-1" in channel "channel-1"
* opening canvas "canvas-146" of user "admin-1"
* waiting for "[data-testid='canvas-editor'] .bn-editor[contenteditable='true']" to appear
* typing "codeStyledText" key by key in "[data-testid='canvas-editor'] .bn-editor"
* pressing "Shift+Home"
* clicking on ".bn-formatting-toolbar [data-test='code']"
* clicking on ".bn-formatting-toolbar button:has-text('Ticket')"
* clicking on "[role='menuitem']:has-text('Create new ticket')"
* waiting for text "Ticket styles cannot be applied to code-formatted text" to appear in "body"

## CV-148 Editing linked text removes the ticket link
* Using browser
* Ensuring user "admin-1" is logged in
* creating canvas "canvas-148" via API for user "admin-1" in channel "channel-1"
* Creating a ticket from the text of canvas "canvas-148" for user "admin-1"
* clicking on "[data-testid='canvas-editor'] .canvas-ticket-anchor"
* pressing "End"
* typing " edited" with the keyboard
* waiting for "[data-testid='canvas-editor'] .canvas-ticket-anchor" to disappear
