import cv2, numpy as np, os, math, json

BASE = r"C:\Users\Charles\Downloads\husk"
VIDEO = os.path.join(BASE, 'public', 'character.mp4')
OUT_DIR = os.path.join(BASE, 'public', 'frames')
os.makedirs(OUT_DIR, exist_ok=True)

cap = cv2.VideoCapture(VIDEO)
total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
fps = cap.get(cv2.CAP_PROP_FPS)
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
duration = total / fps if fps else 0
print(f"Video: {VIDEO}")
print(f"Frames: {total}, FPS: {fps}, Size: {w}x{h}, Duration: {duration:.3f}s")

frames = []
cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
for i in range(total):
    ret, f = cap.read()
    if not ret:
        break
    frames.append(f)
cap.release()
print(f"Loaded {len(frames)} frames")

# Detect background color from corners across several frames
samples = []
for idx in [0, len(frames)//2, len(frames)-1]:
    f = frames[idx]
    hh, ww = f.shape[:2]
    corners = np.concatenate([
        f[0:30, 0:30].reshape(-1, 3),
        f[0:30, ww-30:ww].reshape(-1, 3),
        f[hh-30:hh, 0:30].reshape(-1, 3),
        f[hh-30:hh, ww-30:ww].reshape(-1, 3),
    ], axis=0)
    samples.append(corners.mean(axis=0))
bg_bgr = np.mean(samples, axis=0)
bg_hex = '#%02x%02x%02x' % (int(round(bg_bgr[2])), int(round(bg_bgr[1])), int(round(bg_bgr[0])))
print(f"Background BGR: {bg_bgr.round(1).tolist()}  HEX: {bg_hex}")

def head_centroid(frame, bg):
    diff = np.abs(frame.astype(float) - bg)
    dist = np.sqrt((diff ** 2).sum(axis=2))
    mask = (dist > 18).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    ys, xs = np.where(mask > 0)
    if len(xs) < 100:
        return None
    y1, y2 = ys.min(), ys.max()
    head_h = (y2 - y1) * 0.45
    head_mask = mask.copy()
    head_mask[int(y1 + head_h):, :] = 0
    ys2, xs2 = np.where(head_mask > 0)
    if len(xs2) < 50:
        return (float(xs.mean()), float(ys.mean()))
    return (float(xs2.mean()), float(ys2.mean()))

centroids = []
for i, f in enumerate(frames):
    c = head_centroid(f, bg_bgr)
    centroids.append(c)

valid = [(i, c[0], c[1]) for i, c in enumerate(centroids) if c is not None]
ref_x = float(np.median([v[1] for v in valid]))
ref_y = float(np.median([v[2] for v in valid]))
print(f"Reference head centroid (median): x={ref_x:.2f}, y={ref_y:.2f}")

frame_info = []
for i, c in enumerate(centroids):
    if c is None:
        frame_info.append({'i': i, 'dx': 0, 'dy': 0, 'ang': 0, 'mag': 999})
        continue
    dx = c[0] - ref_x
    dy = c[1] - ref_y  # screen coords: positive = down
    ang = math.degrees(math.atan2(dy, dx))  # 0=right, 90=down, -90=up, 180/-180=left
    mag = math.hypot(dx, dy)
    frame_info.append({'i': i, 'dx': dx, 'dy': dy, 'ang': ang, 'mag': mag})

compass_targets = {
    'UP': -90,
    'UP-RIGHT': -45,
    'RIGHT': 0,
    'DOWN-RIGHT': 45,
    'DOWN': 90,
    'DOWN-LEFT': 135,
    'LEFT': 180,
    'UP-LEFT': -135,
}

def angle_dist(a, b):
    d = abs(a - b) % 360
    return min(d, 360 - d)

mags = [fi['mag'] for fi in frame_info]
median_mag = float(np.median(mags))

compass_frames = {}
for name, target in compass_targets.items():
    candidates = [fi for fi in frame_info if fi['mag'] >= median_mag * 0.35]
    best = min(candidates, key=lambda fi: angle_dist(fi['ang'], target))
    compass_frames[name] = best['i']

# Neutral pose looking directly at camera is at the end of the video (per prompt).
# Use the last frame as center; fall back to min-magnitude frame if needed.
center_frame = len(frames) - 1

print("\n=== IDENTIFIED FRAMES ===")
print(f"CENTER (neutral): frame {center_frame} (mag={frame_info[center_frame]['mag']:.2f}, ang={frame_info[center_frame]['ang']:.1f})")
for name in ['UP','UP-RIGHT','RIGHT','DOWN-RIGHT','DOWN','DOWN-LEFT','LEFT','UP-LEFT']:
    fi = frame_info[compass_frames[name]]
    print(f"{name:12s}: frame {fi['i']:3d}  (ang={fi['ang']:+7.1f} deg, mag={fi['mag']:.2f}, dx={fi['dx']:+.1f}, dy={fi['dy']:+.1f})")

# Select 64 frames evenly distributed along 360 deg circular head rotation trajectory.
N = 64
used2 = set()
selected = []
for k in range(N):
    target_ang = -180 + k * (360.0 / N)  # [-180, 180)
    candidates = sorted(frame_info, key=lambda fi: angle_dist(fi['ang'], target_ang))
    pick = None
    for c in candidates:
        if c['i'] not in used2:
            pick = c['i']
            break
    if pick is None:
        pick = candidates[0]['i']
    used2.add(pick)
    selected.append(pick)

print(f"\nSelected {len(selected)} frames for 360Â° rotation:")
print(selected)
print(f"Unique frames: {len(set(selected))} / {N}")

# Save frames as WebP
for fn in os.listdir(OUT_DIR):
    if fn.endswith('.webp') or fn.endswith('.json'):
        os.remove(os.path.join(OUT_DIR, fn))

for slot, frame_idx in enumerate(selected):
    out_path = os.path.join(OUT_DIR, f'frame_{slot:02d}.webp')
    cv2.imwrite(out_path, frames[frame_idx], [cv2.IMWRITE_WEBP_QUALITY, 80])

center_path = os.path.join(OUT_DIR, 'center.webp')
cv2.imwrite(center_path, frames[center_frame], [cv2.IMWRITE_WEBP_QUALITY, 80])

mapping = {
    'background_hex': bg_hex,
    'background_bgr': [int(round(x)) for x in bg_bgr],
    'total_video_frames': total,
    'fps': fps,
    'video_size': [w, h],
    'center_frame_index': center_frame,
    'compass_frames': compass_frames,
    'rotation_frames': selected,
    'angle_step_degrees': 360.0 / N,
    'angle_start_degrees': -180,
    'note': 'frame_XX.webp corresponds to angle = -180 + XX * 5.625 degrees (atan2(dy,dx): 0=right,90=down,-90=up,+/-180=left)'
}
with open(os.path.join(OUT_DIR, 'mapping.json'), 'w') as mf:
    json.dump(mapping, mf, indent=2)

print(f"\nSaved {N} rotation frames + center.webp to {OUT_DIR}")
print(f"Background: {bg_hex}")

