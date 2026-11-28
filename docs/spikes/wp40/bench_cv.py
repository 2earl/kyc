# WP-40 spike: the same models with OpenCV DNN (what a Cloudflare Container would run).
import time, resource, cv2, numpy as np
cv2.setNumThreads(1)
def cpu(): r = resource.getrusage(resource.RUSAGE_SELF); return r.ru_utime + r.ru_stime
t = cpu(); det = cv2.FaceDetectorYN.create("face_detection_yunet_2023mar.onnx", "", (640, 480)); rec = cv2.FaceRecognizerSF.create("face_recognition_sface_2021dec.onnx", ""); print(f"load: cpu {1000*(cpu()-t):.0f} ms")
rng = np.random.default_rng(1)
for w, h in [(640, 480), (1600, 1000)]:
    img = rng.integers(0, 255, (h, w, 3), dtype=np.uint8); ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])
    t = cpu(); [cv2.imdecode(buf, cv2.IMREAD_COLOR) for _ in range(10)]; print(f"decode {w}x{h} ({len(buf)} B): cpu {100*(cpu()-t):.1f} ms")
img = rng.integers(0, 255, (480, 640, 3), dtype=np.uint8)
det.setInputSize((640, 480)); det.detect(img)
t = cpu(); [det.detect(img) for _ in range(20)]; print(f"yunet 640x480: cpu {50*(cpu()-t):.1f} ms per run")
face = rng.integers(0, 255, (112, 112, 3), dtype=np.uint8); rec.feature(face)
t = cpu(); [rec.feature(face) for _ in range(20)]; print(f"sface 112x112: cpu {50*(cpu()-t):.1f} ms per run")
print(f"max rss {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024:.0f} MB")
