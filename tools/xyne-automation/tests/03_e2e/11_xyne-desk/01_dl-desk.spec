# Xyne Desk DL channels

## Create DL desk, receive customer mail, and send a reply through the mock provider
* using browser
* Ensuring user "admin-1" is logged in
* Creating DL Desk channel "channel-desk-dl-happy-flow" for user "admin-1" in project "project-1"
* clearing mock Desk sent mails for channel "channel-desk-dl-happy-flow" user "admin-1"
* generating mock incoming Desk email "customer-mail-1"
* injecting mock incoming Desk email "customer-mail-1" into channel "channel-desk-dl-happy-flow" for user "admin-1"
* verifying mock Desk email "customer-mail-1" was ingested
* replying to mock Desk email "customer-mail-1" from channel "channel-desk-dl-happy-flow" for user "admin-1"
* verifying mock Desk sent mail count is "1" for incoming email "customer-mail-1"
* verifying latest mock Desk sent mail matches incoming email "customer-mail-1"

## Multiple DL desk channels receive their own incoming mails
* using browser
* Ensuring user "admin-1" is logged in
* Creating DL Desk channel "channel-desk-dl-routing-a" for user "admin-1" in project "project-1"
* Creating DL Desk channel "channel-desk-dl-routing-b" for user "admin-1" in project "project-1"
* Creating DL Desk channel "channel-desk-dl-routing-c" for user "admin-1" in project "project-1"
* generating mock incoming Desk email "routing-mail-a"
* generating mock incoming Desk email "routing-mail-b"
* generating mock incoming Desk email "routing-mail-c"
* injecting mock incoming Desk email "routing-mail-a" into channel "channel-desk-dl-routing-a" for user "admin-1"
* injecting mock incoming Desk email "routing-mail-b" into channel "channel-desk-dl-routing-b" for user "admin-1"
* injecting mock incoming Desk email "routing-mail-c" into channel "channel-desk-dl-routing-c" for user "admin-1"
* verifying mock Desk email "routing-mail-a" was ingested
* verifying mock Desk email "routing-mail-b" was ingested
* verifying mock Desk email "routing-mail-c" was ingested
* verifying Desk channel "channel-desk-dl-routing-a" contains only email "routing-mail-a" for user "admin-1"
* verifying Desk channel "channel-desk-dl-routing-b" contains only email "routing-mail-b" for user "admin-1"
* verifying Desk channel "channel-desk-dl-routing-c" contains only email "routing-mail-c" for user "admin-1"

## Member in three DLs receives all DL mails and stops receiving removed DL mails
* using browser
* Ensuring user "admin-1" is logged in
* resetting mock DL provider state
* creating mock DL "mock-dl-a"
* creating mock DL "mock-dl-b"
* creating mock DL "mock-dl-c"
* adding member "desk-member@example.test" to mock DL "mock-dl-a"
* adding member "desk-member@example.test" to mock DL "mock-dl-b"
* adding member "desk-retained-member@example.test" to mock DL "mock-dl-b"
* adding member "desk-member@example.test" to mock DL "mock-dl-c"
* sending mock provider mail "first-mail-a" to mock DL "mock-dl-a"
* sending mock provider mail "first-mail-b" to mock DL "mock-dl-b"
* sending mock provider mail "first-mail-c" to mock DL "mock-dl-c"
* verifying mock inbox "desk-member@example.test" total mail count is "3"
* verifying mock inbox "desk-member@example.test" has "1" mails from mock DL "mock-dl-a"
* verifying mock inbox "desk-member@example.test" has "1" mails from mock DL "mock-dl-b"
* verifying mock inbox "desk-member@example.test" has "1" mails from mock DL "mock-dl-c"
* removing member "desk-member@example.test" from mock DL "mock-dl-b"
* sending mock provider mail "second-mail-a" to mock DL "mock-dl-a"
* sending mock provider mail "second-mail-b" to mock DL "mock-dl-b"
* sending mock provider mail "second-mail-c" to mock DL "mock-dl-c"
* verifying mock inbox "desk-member@example.test" total mail count is "5"
* verifying mock inbox "desk-member@example.test" has "2" mails from mock DL "mock-dl-a"
* verifying mock inbox "desk-member@example.test" has "1" mails from mock DL "mock-dl-b"
* verifying mock inbox "desk-member@example.test" has "2" mails from mock DL "mock-dl-c"
