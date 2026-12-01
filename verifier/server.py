"""
2earl KYC face verifier (WP-40). Compares one reference face with up to eight probe images.

POST /compare  {"reference": <base64 JPEG>, "probes": [<base64 JPEG>, ...]}
  -> {"reference_face": bool, "reference_faces": int,
      "probes": [{"face": bool, "similarity": float | null, "faces": int}, ...]}
  `faces` / `reference_faces` count the confident faces in each image (CCR-25).
GET  /health   -> {"ok": true}

Images are decoded in memory, never written anywhere, and never logged. The KYC Worker decrypts
them and is the only caller (the container has no internet access and no other route in).
"""
import base64, binascii, json, os, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2
import numpy as np

MODELS = os.environ.get("MODELS", "/models")
MAX_BODY = 8 * 1024 * 1024
MAX_PROBES = 8
MIN_SCORE = 0.8  # detector confidence; lower faces are treated as absent

cv2.setNumThreads(1)
_detector = cv2.FaceDetectorYN.create(f"{MODELS}/face_detection_yunet_2023mar.onnx", "", (320, 320), MIN_SCORE)
_recognizer = cv2.FaceRecognizerSF.create(f"{MODELS}/face_recognition_sface_2021dec.onnx", "")
_lock = threading.Lock()


def embed(jpeg: bytes):
    """The embedding of the largest confident face (or None) and how many confident faces."""
    img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return None, 0
    h, w = img.shape[:2]
    with _lock:
        _detector.setInputSize((w, h))
        _, faces = _detector.detect(img)
        if faces is None or len(faces) == 0:
            return None, 0
        face = max(faces, key=lambda f: f[2] * f[3])
        return _recognizer.feature(_recognizer.alignCrop(img, face)), int(len(faces))


def compare(body: dict) -> dict:
    ref, ref_count = embed(base64.b64decode(body["reference"], validate=True))
    out = []
    for p in body["probes"]:
        e, count = embed(base64.b64decode(p, validate=True))
        sim = None
        if ref is not None and e is not None:
            with _lock:
                sim = float(_recognizer.match(ref, e, cv2.FaceRecognizerSF_FR_COSINE))
        out.append({"face": e is not None, "similarity": sim, "faces": count})
    return {"reference_face": ref is not None, "reference_faces": ref_count, "probes": out}


def valid(body) -> bool:
    return (
        isinstance(body, dict)
        and isinstance(body.get("reference"), str)
        and isinstance(body.get("probes"), list)
        and 0 < len(body["probes"]) <= MAX_PROBES
        and all(isinstance(p, str) for p in body["probes"])
    )


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # never log requests: they carry faces
        pass

    def send(self, code: int, obj: dict) -> None:
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.send(200, {"ok": True}) if self.path == "/health" else self.send(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/compare":
            return self.send(404, {"error": "not_found"})
        try:
            n = int(self.headers.get("content-length") or 0)
        except ValueError:
            return self.send(400, {"error": "bad_request"})
        if n <= 0 or n > MAX_BODY:
            return self.send(413, {"error": "too_large"})
        try:
            body = json.loads(self.rfile.read(n))
        except ValueError:
            return self.send(400, {"error": "bad_json"})
        if not valid(body):
            return self.send(422, {"error": "bad_request"})
        try:
            return self.send(200, compare(body))
        except (binascii.Error, ValueError):
            return self.send(422, {"error": "bad_image"})


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
