"""Verifier tests that need no real face: input checks, no-face answers, no logging. Run: python -m unittest."""
import base64, json, os, sys, threading, unittest, urllib.request, urllib.error
from http.server import ThreadingHTTPServer

os.environ.setdefault("MODELS", os.path.dirname(os.path.abspath(__file__)) + "/models")
import cv2, numpy as np  # noqa: E402
import server  # noqa: E402


def jpeg(seed: int, w=320, h=240) -> str:
    img = np.random.default_rng(seed).integers(0, 255, (h, w, 3), dtype=np.uint8)
    return base64.b64encode(cv2.imencode(".jpg", img)[1].tobytes()).decode()


class VerifierTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def post(self, body):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        req = urllib.request.Request(self.base + "/compare", data=data, headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_health(self):
        with urllib.request.urlopen(self.base + "/health") as r:
            self.assertEqual(json.loads(r.read()), {"ok": True})

    def test_no_face_is_reported_not_guessed(self):
        code, body = self.post({"reference": jpeg(1), "probes": [jpeg(2), jpeg(3)]})
        self.assertEqual(code, 200)
        self.assertEqual(
            body,
            {
                "reference_face": False,
                "reference_faces": 0,
                "probes": [{"face": False, "similarity": None, "faces": 0}] * 2,
            },
        )

    def test_refuses_bad_input(self):
        self.assertEqual(self.post(b"not json")[0], 400)
        self.assertEqual(self.post({"reference": jpeg(1), "probes": []})[0], 422)
        self.assertEqual(self.post({"reference": jpeg(1), "probes": [jpeg(2)] * 9})[0], 422)
        self.assertEqual(self.post({"reference": "%%%", "probes": [jpeg(2)]})[0], 422)
        code, body = self.post({"reference": base64.b64encode(b"not an image").decode(), "probes": [jpeg(2)]})
        self.assertEqual((code, body["reference_face"]), (200, False))

    def test_never_logs_requests(self):
        self.assertIsNone(server.Handler.log_message(None, "%s", "x"))

    def test_concurrent_different_sizes(self):
        from concurrent.futures import ThreadPoolExecutor

        def make_img(w, h):
            img = np.zeros((h, w, 3), dtype=np.uint8)
            ok, buf = cv2.imencode(".jpg", img)
            self.assertTrue(ok)
            return base64.b64encode(buf.tobytes()).decode()

        sizes = [(120, 120), (200, 140), (160, 240), (300, 180)] * 3

        def call(sz):
            img = make_img(*sz)
            return self.post({"reference": img, "probes": [img]})

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(call, sizes))
        for code, body in results:
            self.assertEqual(code, 200)
            self.assertFalse(body["reference_face"])


if __name__ == "__main__":
    unittest.main()
