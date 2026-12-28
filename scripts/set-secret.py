#!/usr/bin/env python3
"""Set a Worker secret from a file, without printing it.
Usage: set-secret.py <script-name> <secret-name> <value-file>"""
import json, sys, urllib.request, urllib.error
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ACCOUNT_ID = "3903e7cd24b94405b411952b3bcaf749"
script, name, path = sys.argv[1], sys.argv[2], sys.argv[3]
value = open(path, encoding="utf-8").read().strip()
body = json.dumps({"name": name, "type": "secret_text", "text": value}).encode()
req = urllib.request.Request(
    f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/workers/scripts/{script}/secrets",
    data=body, headers={"Content-Type": "application/json"}, method="PUT")
add_surrogate_to_request(req, "custom.cloudflare", entry_name="access_token", allowed_hosts=["api.cloudflare.com"])
try:
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = read_json_response(resp)
    print("secret set:", name, "success:", data.get("success"))
except urllib.error.HTTPError as exc:
    print(f"HTTP {exc.code}: {exc.read().decode('utf-8','replace')[:400]}", file=sys.stderr)
    sys.exit(1)
