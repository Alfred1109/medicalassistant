"""Render only on authenticated request, without persisting a second video or JPEG."""
import base64

import cv2


def render_preview(path, sample):
    cap = cv2.VideoCapture(str(path))
    try:
        if not cap.set(cv2.CAP_PROP_POS_FRAMES, sample["frame"]):
            return None
        ok, frame = cap.read()
        if not ok:
            return None
    finally:
        cap.release()
    h, w = frame.shape[:2]
    scale = min(1, 640 / max(h, w))
    frame = cv2.resize(frame, (max(1, round(w * scale)), max(1, round(h * scale))))
    points = {int(k): (round(x * w * scale), round(y * h * scale))
              for k, (x, y) in sample["points"].items()}
    for a, b in ((11, 12), (11, 13), (13, 15), (12, 14), (14, 16), (11, 23), (12, 24),
                 (23, 24), (23, 25), (25, 27), (24, 26), (26, 28)):
        if a in points and b in points:
            cv2.line(frame, points[a], points[b], (45, 50, 40), 5, cv2.LINE_AA)
            cv2.line(frame, points[a], points[b], (170, 255, 55), 3, cv2.LINE_AA)
    for point in points.values():
        cv2.circle(frame, point, 5, (0, 120, 255), -1, cv2.LINE_AA)
    ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return "data:image/jpeg;base64," + base64.b64encode(encoded).decode() if ok else None
