locals {
  valkey_primary = var.engine == "valkey" ? one([
    for c in google_memorystore_instance.this[0].endpoints[0].connections : c.psc_auto_connection[0]
    if c.psc_auto_connection[0].connection_type == "CONNECTION_TYPE_PRIMARY"
  ]) : null
}

output "instance_id" {
  value = var.engine == "valkey" ? google_memorystore_instance.this[0].id : google_redis_instance.this[0].id
}

output "redis" {
  value = var.engine == "valkey" ? {
    mode     = "managed"
    host     = local.valkey_primary.ip_address
    port     = local.valkey_primary.port
    tls      = true
    iam_auth = true
    } : {
    mode     = "managed"
    host     = google_redis_instance.this[0].host
    port     = google_redis_instance.this[0].port
    tls      = var.tls
    iam_auth = false
  }
}

# Empty for valkey: IAM auth has no password.
output "redis_auth" {
  value     = var.engine == "valkey" ? "" : google_redis_instance.this[0].auth_string
  sensitive = true
}

# Memorystore for Redis CA certificates; empty for valkey.
output "server_ca_certs" {
  value = var.engine == "valkey" ? [] : [for c in google_redis_instance.this[0].server_ca_certs : c.cert]
}
