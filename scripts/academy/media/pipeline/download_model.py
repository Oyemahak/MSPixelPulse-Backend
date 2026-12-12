"""Downloads the pinned Kokoro-82M model and voices into a local folder (skips files already present)."""
import hashlib, json, sys
from pathlib import Path
from huggingface_hub import hf_hub_download

REPO = "hexgrad/Kokoro-82M"
config = json.loads(Path(sys.argv[1]).read_text())
target = Path(sys.argv[2]); target.mkdir(parents=True, exist_ok=True)
files = ["config.json", "kokoro-v1_0.pth"] + [f"voices/{name}.pt" for name in config["voices"]]
lines = [f"# Kokoro-82M local copy", "", f"- Repository: https://huggingface.co/{REPO}", f"- Revision (commit): `{config['revision']}`", "", "| File | Bytes | SHA256 |", "| --- | --- | --- |"]
for name in files:
    path = target / name
    if not path.exists():
        hf_hub_download(REPO, name, revision=config["revision"], local_dir=target)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    lines.append(f"| `{name}` | {path.stat().st_size} | `{digest}` |")
    print(name, path.stat().st_size, digest[:8])
(target / "FILES.md").write_text("\n".join(lines) + "\n")
