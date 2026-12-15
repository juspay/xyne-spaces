# Xyne Desk ticket actions: compose, AI controls, recipients, filters and merge

## Compose mail creates a Desk ticket and the ticket can be merged and unmerged
* using browser
* Ensuring user "admin-1" is logged in
* Creating personal Desk channel "channel-desk-compose-merge-flow" for user "admin-1" in project "project-1"
* clearing mock Desk sent mails for channel "channel-desk-compose-merge-flow" user "admin-1"
* composing mock Desk email "compose-mail-1" from channel "channel-desk-compose-merge-flow" for user "admin-1"
* verifying mock Desk email "compose-mail-1" was ingested
* verifying latest mock Desk composed mail matches "compose-mail-1"
* generating mock incoming Desk email "merge-target-mail-1"
* injecting mock incoming Desk email "merge-target-mail-1" into channel "channel-desk-compose-merge-flow" for user "admin-1"
* verifying mock Desk email "merge-target-mail-1" was ingested
* merging mock Desk ticket "compose-mail-1" into "merge-target-mail-1" as user "admin-1"
* verifying mock Desk ticket "compose-mail-1" is merged into "merge-target-mail-1"
* unmerging mock Desk ticket "compose-mail-1" as user "admin-1"
* verifying mock Desk ticket "compose-mail-1" is unmerged

## Desk ticket exposes compose Ask AI and rewrite controls without invoking external AI
* using browser
* Ensuring user "admin-1" is logged in
* Creating personal Desk channel "channel-desk-ai-rewrite-controls" for user "admin-1" in project "project-1"
* generating mock incoming Desk email "ai-rewrite-mail-1"
* injecting mock incoming Desk email "ai-rewrite-mail-1" into channel "channel-desk-ai-rewrite-controls" for user "admin-1"
* verifying mock Desk email "ai-rewrite-mail-1" was ingested
* verifying Desk compose control is available for channel "channel-desk-ai-rewrite-controls" user "admin-1"
* verifying Desk AI and rewrite controls are available for email "ai-rewrite-mail-1"

## Reply recipients and Desk filters remain correct
* using a browser with viewport "1920"x"1080"
* Ensuring user "admin-1" is logged in
* Creating personal Desk channel "channel-desk-recipients-filters" for user "admin-1" in project "project-1"
* generating mock incoming Desk email "recipient-filter-mail-1" with reply-all recipients and attachment
* injecting mock incoming Desk email "recipient-filter-mail-1" into channel "channel-desk-recipients-filters" for user "admin-1"
* verifying mock Desk email "recipient-filter-mail-1" was ingested
* replying to mock Desk email "recipient-filter-mail-1" from channel "channel-desk-recipients-filters" for user "admin-1"
* verifying mock Desk sent mail count is "1" for incoming email "recipient-filter-mail-1"
* verifying latest mock Desk sent mail matches incoming email "recipient-filter-mail-1"
* replying all to mock Desk email "recipient-filter-mail-1" from channel "channel-desk-recipients-filters" for user "admin-1"
* verifying mock Desk sent mail count is "2" for incoming email "recipient-filter-mail-1"
* verifying latest mock Desk sent reply-all mail matches incoming email "recipient-filter-mail-1"
* verifying Desk priority and status filters work for channel "channel-desk-recipients-filters" user "admin-1"

## Auto Merge ON combines matching emails
tags: quarantine

Quarantined: auto-merge duplicate detection queries Vespa (vespaDuplicateDetector), which the Docker test stack does not run.

* using browser
* Ensuring user "admin-1" is logged in
* Creating personal Desk channel "channel-desk-auto-merge-on" for user "admin-1" in project "project-1"
* setting Desk auto-merge "on" for channel "channel-desk-auto-merge-on" user "admin-1"
* generating mock Desk email pair "auto-merge-on-mail-1" and "auto-merge-on-mail-2" with the same subject and domain
* injecting mock incoming Desk email "auto-merge-on-mail-1" into channel "channel-desk-auto-merge-on" for user "admin-1"
* waiting for "2" seconds
* injecting mock incoming Desk email "auto-merge-on-mail-2" into channel "channel-desk-auto-merge-on" for user "admin-1"
* verifying mock Desk emails "auto-merge-on-mail-1" and "auto-merge-on-mail-2" share one conversation

## Auto Merge OFF keeps emails separate and manual merge/demerge remains available
* using browser
* Ensuring user "admin-1" is logged in
* Creating personal Desk channel "channel-desk-auto-merge-off" for user "admin-1" in project "project-1"
* setting Desk auto-merge "off" for channel "channel-desk-auto-merge-off" user "admin-1"
* generating mock Desk email pair "auto-merge-off-mail-1" and "auto-merge-off-mail-2" with the same subject and domain
* injecting mock incoming Desk email "auto-merge-off-mail-1" into channel "channel-desk-auto-merge-off" for user "admin-1"
* injecting mock incoming Desk email "auto-merge-off-mail-2" into channel "channel-desk-auto-merge-off" for user "admin-1"
* verifying mock Desk emails "auto-merge-off-mail-1" and "auto-merge-off-mail-2" have separate conversations
* merging mock Desk ticket "auto-merge-off-mail-1" into "auto-merge-off-mail-2" as user "admin-1"
* verifying mock Desk ticket "auto-merge-off-mail-1" is merged into "auto-merge-off-mail-2"
* unmerging mock Desk ticket "auto-merge-off-mail-1" through the UI for user "admin-1"
* verifying mock Desk ticket "auto-merge-off-mail-1" is unmerged
