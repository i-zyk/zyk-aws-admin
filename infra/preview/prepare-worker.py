"""Verify a release artifact and generate the Worker config from trusted inputs."""

import argparse
import json
import re
import stat
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

MAX_WORKER_FILES = 250 * 1024 * 1024
WORKER_ENTRY = "apps/web/.preview-worker/worker.js"
ASSET_PREFIX = "apps/web/.open-next/assets/"


def prepare(artifact, directory, pr, revision, image_digest):
    if not 1 <= pr <= 9_999_999_999 or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Invalid preview ID or revision")
    with ZipFile(artifact) as archive:
        manifest_entry = archive.getinfo("preview-manifest.json")
        if manifest_entry.file_size > 4096:
            raise ValueError("Preview manifest is too large")
        manifest = json.loads(archive.read(manifest_entry))
        if (manifest.get("pr"), manifest.get("revision"), manifest.get("imageDigest")) != (
            pr, revision, image_digest
        ):
            raise ValueError("Worker bundle does not match the promoted build")
        entries = [archive.getinfo(WORKER_ENTRY)]
        entries += [
            entry for entry in archive.infolist()
            if entry.filename.startswith(ASSET_PREFIX) and not entry.is_dir()
        ]
        if sum(entry.file_size for entry in entries) > MAX_WORKER_FILES:
            raise ValueError("Worker bundle is too large")
        directory.mkdir(exist_ok=False)
        for entry in entries:
            name = "worker.js" if entry.filename == WORKER_ENTRY else (
                "assets/" + entry.filename.removeprefix(ASSET_PREFIX)
            )
            relative = PurePosixPath(name)
            if (
                relative.is_absolute() or ".." in relative.parts or "\\" in name
                or stat.S_ISLNK(entry.external_attr >> 16)
            ):
                raise ValueError("Unexpected path in Worker bundle")
            target = directory / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                out.write(archive.read(entry))
    preview = f"pr-{pr}"
    config = {
        "name": f"zyk-aws-admin-web-{preview}",
        "main": "worker.js",
        "compatibility_date": "2026-10-20",
        "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
        "routes": [{"pattern": f"{preview}.preview.izyk.online", "custom_domain": True}],
        "vars": {
            "BACKEND_PREVIEW_ID": preview,
            "BACKEND_REGION": "us-east-2",
            "BACKEND_URL": "https://api-preview.izyk.online",
        },
        "workers_dev": False,
        "preview_urls": False,
        "assets": {"directory": "assets", "binding": "ASSETS"},
        "images": {"binding": "IMAGES"},
        "observability": {"enabled": True},
    }
    (directory / "wrangler.json").write_text(json.dumps(config), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("artifact", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("pr", type=int)
    parser.add_argument("revision")
    parser.add_argument("image_digest")
    args = parser.parse_args()
    prepare(args.artifact, args.directory, args.pr, args.revision, args.image_digest)


if __name__ == "__main__":
    main()
