// AI provisioning (LiteLLM teams, users and keys for Claw) is removed: its LiteLLM admin calls
// would answer a new API key the backend would have to read, and nothing outside goes direct any
// more. The AiProvisioningStatus and OrgLLMServiceAccountCredential tables stay. Kept commented
// out for reference.
//
