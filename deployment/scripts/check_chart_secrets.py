#!/usr/bin/env python3
"""Every key a chart reads from a Secret the platform module writes must be written by the module.

A chart's secretEnv entry without optional: true becomes a secretKeyRef the kubelet must resolve:
a key missing from the Secret keeps the pod in CreateContainerConfigError. This compares the
secretEnv of every chart under helm-charts/charts with the Secrets in secret_data
(deployment/terraform/modules/platform/locals.tf). Secrets the module doesn't write are skipped:
they come from the operator (extra_secret_data or their own).

Standard library only. Usage: check_chart_secrets.py [repo root]
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[2])
LOCALS = ROOT / "deployment/terraform/modules/platform/locals.tf"
CHARTS = ROOT / "helm-charts/charts"


def module_secrets():
    """{secret name: set of keys} from the secret_data block of locals.tf."""
    text = LOCALS.read_text()
    start = text.index("  secret_data = {\n")
    secrets, current = {}, None
    for line in text[start:].splitlines()[1:]:
        if line == "  }":
            break
        if m := re.match(r'^    "([a-z0-9-]+)" = \{$', line):
            current = secrets.setdefault(m.group(1), set())
        elif current is not None and (m := re.match(r"^      ([A-Za-z_][A-Za-z0-9_]*)\s+=", line)):
            current.add(m.group(1))
    return secrets


def unquote(value):
    value = value.split(" #", 1)[0].strip()
    return value[1:-1] if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'" else value


def chart_refs(values):
    """[(env name, secret name, key, optional)] from a values.yaml's top-level secretEnv map."""
    refs, entry, inside = [], None, False
    for line in values.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line.startswith(" "):
            inside = line.split("#", 1)[0].strip() == "secretEnv:"
            entry = None
            continue
        if not inside:
            continue
        if m := re.match(r"^  ([A-Za-z_][A-Za-z0-9_]*):\s*$", line):
            entry = {"env": m.group(1)}
            refs.append(entry)
        elif entry is not None and (m := re.match(r"^    (name|key|optional):\s*(.+)$", line)):
            entry[m.group(1)] = unquote(m.group(2))
    return [(r["env"], r.get("name"), r.get("key"), r.get("optional") == "true") for r in refs]


def main():
    written = module_secrets()
    missing = []
    for values in sorted(CHARTS.glob("*/values.yaml")):
        for env, secret, key, optional in chart_refs(values):
            if optional or secret not in written or key in written[secret]:
                continue
            missing.append(f"{values.relative_to(ROOT)}: {env} reads {secret}/{key}, which the platform module does not write")
    for line in missing:
        print(line)
    if missing:
        print("Write the key in secret_data (and app_secrets, secrets.sh, docs/reference/secrets.md), or mark the entry optional: true.")
        return 1
    print(f"chart secretEnv keys: all written ({len(written)} Secrets in secret_data)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
