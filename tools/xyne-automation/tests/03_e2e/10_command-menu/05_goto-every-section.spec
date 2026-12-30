# Cmd+K /goto Every Sidebar Section E2E Flow
> One row per sidebar section an admin sees: /goto <section> opens that section's page.
> Read-only: admin-1 only moves between pages. Each path allows sub-pages (a section may open its
> last-used view, e.g. /chat/dir/<channel>).

|section         |path             |
|----------------|-----------------|
|Chat            |/chat/dir/*      |
|DMs             |/chat/dm/*       |
|Activity        |/chat/activity/* |
|Recordings      |/recordings/*    |
|Tickets         |/projects/*      |
|Support         |/support/*       |
|My Canvas       |/chat/canvas/*   |
|Administration  |/organisations/* |
|Analytics       |/analytics/*     |
|Forms           |/forms/*         |

## /goto opens the chosen section
* Using browser
* Ensuring user "admin-1" is logged in
* Opening command menu
* Typing "/goto " in command menu
* typing <section> with the keyboard
* Picking <section> in command menu
* verifying user is redirected to <path>
* verifying "[role='dialog'] [cmdk-root]" is not visible
