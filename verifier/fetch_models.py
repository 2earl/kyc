"""Downloads the face models named in models.json and refuses any file whose SHA-256 differs."""
import hashlib, json, sys, urllib.request
from pathlib import Path

BASE = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/"

def main(out: str) -> None:
    for m in json.loads(Path(__file__).with_name("models.json").read_text())["models"]:
        data = urllib.request.urlopen(BASE + m["path"], timeout=120).read()
        digest = hashlib.sha256(data).hexdigest()
        if digest != m["sha256"]:
            sys.exit(f"{m['name']}: sha256 {digest} != {m['sha256']}")
        Path(out, m["name"]).write_bytes(data)
        print(f"{m['name']}: ok ({len(data)} bytes, {m['licence']})")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".")
