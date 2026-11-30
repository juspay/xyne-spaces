# Long-term memory (Hindsight)

Hindsight gives claw memory across sessions: after a session it extracts facts with an LLM, and
at the start of the next one claw recalls what is relevant. Without it, claw remembers nothing
between sessions.

## Two ways to get it

| Option | Set | claw uses |
|---|---|---|
| deploy it in the cluster | `enable_hindsight = true` | `http://hindsight-api.hindsight:8888` |
| use one you already run | `hindsight = { url = "https://hindsight.example.com", tenant = "default" }` | that URL; it wins over the deployed one |

With neither, memory is off.

## Deploy it

`enable_hindsight = true` in `02-platform.tfvars` installs the upstream `vectorize-io/hindsight`
chart (v1.2.3) in its own `hindsight` namespace. It brings its own pgvector Postgres, separate
from the install's database. The first start runs the database migrations before the API
listens; the startup probe allows 10 minutes.

Hindsight needs an LLM to extract facts, and `hindsight-api` exits at start without a key. In
`02-platform.secrets.tfvars`, inside `app_secrets`:

```hcl
hindsight_llm_api_key = "…"
```

and the provider, model and endpoint in `02-platform.tfvars`:

```hcl
addon_values = {
  hindsight = <<-YAML
    api:
      env:
        HINDSIGHT_API_LLM_PROVIDER: openai
        HINDSIGHT_API_LLM_MODEL: gpt-4.1-mini
        HINDSIGHT_API_LLM_BASE_URL: https://llm-gateway.example.com/v1
  YAML
}
```

Any OpenAI-compatible gateway works with provider `openai`, as long as it accepts
`response_format` with a strict JSON schema, which reflect uses. If yours does not, set
`HINDSIGHT_API_LLM_PROVIDER: litellm` and `HINDSIGHT_API_LLM_STRUCTURED_OUTPUT_IN_PROMPT: "true"`.
`02-platform` writes the key to `hindsight-secrets` in the `hindsight` namespace, and the doctor
fails while it is missing.

| Optional | Where |
|---|---|
| `hindsight_api_key`: Hindsight then accepts only calls that send it, and claw and claw-auth send it | `app_secrets`; empty leaves the API open inside the cluster |
| an external Postgres instead of the bundled one | `addon_values["hindsight"]`: `postgresql.enabled: false`, `postgresql.external.*` |
| the bundled database's password | the chart default is the literal `hindsight`; change it through the same values |

## Check it works

```bash
kubectl -n hindsight get pods
kubectl -n hindsight logs deploy/hindsight-api | grep -i llm              # the provider and model it uses
kubectl -n xyne-apps get deploy xyne-claw \
  -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="HINDSIGHT_URL")].value}'
```

The last line prints the address claw uses; nothing means memory is off. If Hindsight is up but
stores nothing, its LLM key or provider settings are wrong: the API logs say which.
