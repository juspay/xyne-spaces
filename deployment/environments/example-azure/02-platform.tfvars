subscription_id            = "00000000-0000-0000-0000-000000000000"
region                     = "centralindia"
state_resource_group_name  = "example-tfstate"
state_storage_account_name = "exampletfstate"
state_container_name       = "tfstate"
state_key                  = "xyne/01-infra/terraform.tfstate"

kubelogin_login = "azurecli"

namespace      = "xyne"
domain         = "spaces.example.com"
chart_revision = "chart-1.356.0"
root_revision  = "main"
image_registry = ""
image_tag      = ""
acme_email     = "ops@example.com"

enable_vespa      = false
enable_monitoring = false
enable_sandbox    = false
enable_hindsight  = false

hindsight = {
  url    = ""
  tenant = "default"
}

apps = {
  xyne-claw = { enabled = false }
}

workers = [
  { name = "default" },
]

app_secrets = {
  jwt_secret                       = "replace-with-32-or-more-random-characters"
  zero_auth_secret                 = "replace-with-32-or-more-random-characters"
  zero_admin_password              = "replace-with-16-or-more-chars"
  encryption_key                   = "replace-with-64-hex-characters"
  spaces_signing_private_key       = "replace-with-pkcs8-p256-private-key-pem"
  spaces_signing_public_key        = "replace-with-matching-spki-public-key-pem"
  claw_auth_signing_private_key    = "replace-with-pkcs8-p256-private-key-pem"
  claw_auth_signing_public_key     = "replace-with-matching-spki-public-key-pem"
  claw_runtime_signing_private_key = "replace-with-pkcs8-p256-private-key-pem"
  claw_runtime_signing_public_key  = "replace-with-matching-spki-public-key-pem"
  claw_auth_encryption_key         = "replace-with-64-hex-characters"
  ysweet_auth                      = "replace-with-private_key-from-y-sweet-gen-auth"
  ysweet_server_token              = "replace-with-server_token-from-y-sweet-gen-auth"
  transcription_agent_api_key      = "replace-with-32-or-more-random-characters"
  form_field_text_hash_key         = "replace-with-64-hex-characters"
  internal_s2s_key                 = "replace-with-32-or-more-random-characters"
}
