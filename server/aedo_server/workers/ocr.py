"""Reconoce el texto de una página escaneada o fotografiada."""

from __future__ import annotations

import base64
import json
import math
import os
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from base import Pipe, explain  # noqa: E402

MAX_SIDE = 2600
# Una imagen pequeña en el disco puede ocupar toda la memoria al abrirla. Lo lee OpenCV al cargarse.
os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "120000000"


def lines(result, width: int, height: int) -> list[dict]:
    """Cada línea con su caja, enderezada: una página torcida mezclaría renglones vecinos."""
    boxes = [] if result.boxes is None else result.boxes.tolist()
    turns = sorted(math.atan2(b[1][1] - b[0][1], b[1][0] - b[0][0]) for b in boxes if b[1][0] - b[0][0] > width * 0.15)
    a = turns[len(turns) // 2] if turns else 0.0
    a = a if abs(a) < 0.35 else 0.0
    cos, sin, cx, cy = math.cos(-a), math.sin(-a), width / 2, height / 2
    out = []
    for box, text, score in zip(boxes, result.txts or (), result.scores or (), strict=False):
        if score < 0.5 or not text.strip():
            continue
        p = [((x - cx) * cos - (y - cy) * sin + cx, (x - cx) * sin + (y - cy) * cos + cy) for x, y in box]
        left, right = (p[0][0] + p[3][0]) / 2, (p[1][0] + p[2][0]) / 2
        top, bottom = (p[0][1] + p[1][1]) / 2, (p[2][1] + p[3][1]) / 2
        out.append(
            {"text": text, "x": round(left, 1), "y": round(top, 1), "w": round(right - left, 1), "h": round(bottom - top, 1)}
        )
    return out


def main() -> None:
    pipe = Pipe()
    try:
        import cv2
        import numpy as np
        from rapidocr import RapidOCR

        threads = max(1, min(8, (os.cpu_count() or 4) // 2))
        read = RapidOCR(params={"EngineConfig.onnxruntime.intra_op_num_threads": threads, "Global.max_side_len": MAX_SIDE})
    except BaseException as e:  # noqa: BLE001 - cualquier fallo al cargar debe llegar al servidor
        traceback.print_exc()
        pipe.send({"event": "failed", **explain(e)})
        raise SystemExit(1) from e
    pipe.send({"event": "ready", "sample_rate": 0})
    for raw in sys.stdin:
        if not raw.strip():
            continue
        req = json.loads(raw)
        try:
            try:
                img = cv2.imdecode(np.frombuffer(base64.b64decode(req["image"]), np.uint8), cv2.IMREAD_COLOR)
            except cv2.error:
                img = None  # demasiado grande
            if img is None:
                raise ValueError("not an image, or too large")
            h, w = img.shape[:2]
            if max(h, w) > MAX_SIDE:
                k = MAX_SIDE / max(h, w)
                img = cv2.resize(img, (round(w * k), round(h * k)), interpolation=cv2.INTER_AREA)
                h, w = img.shape[:2]
            pipe.send({"id": req["id"], "ok": True, "width": w, "height": h, "lines": lines(read(img), w, h)})
        except Exception as e:  # noqa: BLE001 - una página fallida no debe tumbar el proceso
            traceback.print_exc()
            pipe.send({"id": req["id"], "ok": False, **explain(e)})


if __name__ == "__main__":
    main()
