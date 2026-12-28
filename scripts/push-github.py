#!/usr/bin/env python3
"""Push the working tree to eyalzf/family-recipes main via the Git Data API
(blobs -> tree -> commit with parent -> update ref). The repo is public:
build outputs and generated assets are excluded, and no secrets may be in
the tree (check before running). Prints no credentials."""
import base64, json, sys, urllib.error, urllib.request
from pathlib import Path
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

REPO = "eyalzf/family-recipes"
BRANCH = "main"
EXCLUDE_DIRS = {"node_modules", "dist", ".git", "__pycache__", ".wrangler", "icon-options"}
EXCLUDE_FILES = {"worker/bundle.js", "worker/src/dist-assets.ts"}

def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "muse-github-skill"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request("https://api.github.com" + path, data=data,
                                 headers=headers, method=method)
    add_surrogate_to_request(req, "custom.github", entry_name="access_token",
                             allowed_hosts=["api.github.com"])
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return read_json_response(resp)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"HTTP {exc.code} on {method} {path}\n"
                           f"{exc.read().decode('utf-8', 'replace')[:400]}")

def main():
    message = sys.argv[1] if len(sys.argv) > 1 else "Update family recipes"
    root = Path(__file__).resolve().parent.parent
    files = []
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root).as_posix()
        if any(part in EXCLUDE_DIRS for part in p.relative_to(root).parts[:-1]):
            continue
        if rel in EXCLUDE_FILES:
            continue
        files.append((rel, p))
    ref = call("GET", f"/repos/{REPO}/git/ref/heads/{BRANCH}")
    parent = ref["object"]["sha"]
    entries = []
    for rel, p in files:
        blob = call("POST", f"/repos/{REPO}/git/blobs",
                    {"content": base64.b64encode(p.read_bytes()).decode(), "encoding": "base64"})
        entries.append({"path": rel, "mode": "100644", "type": "blob", "sha": blob["sha"]})
    tree = call("POST", f"/repos/{REPO}/git/trees", {"tree": entries})
    commit = call("POST", f"/repos/{REPO}/git/commits",
                  {"message": message, "tree": tree["sha"], "parents": [parent]})
    call("PATCH", f"/repos/{REPO}/git/refs/heads/{BRANCH}",
         {"sha": commit["sha"], "force": False})
    print(f"pushed {len(files)} files, commit {commit['sha']} (parent {parent[:7]})")

if __name__ == "__main__":
    main()
