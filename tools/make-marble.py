#!/usr/bin/env python3
"""Makes the plant lab's marble title-bar textures: tiles that repeat seamlessly both ways,
like the .xpm pixmaps old X11 window managers (fvwm, twm) tiled across their title bars.

    python3 tools/make-marble.py            # writes textures/marble-*.png

Plain Python (no numpy or Pillow): periodic value noise, summed over octaves, bent into
veins with a sine, then mapped through a colour ramp. Change RAMPS or the numbers in
marble() and run it again; the page picks the new files up on reload.
"""
import math, os, random, struct, zlib

SIZE = 256  # a power of two, so every octave's lattice wraps exactly

# Dark to light. The green is the active title bar; the grey one is for tabs not in front.
RAMPS = {
    'marble-green': [(0.00, (6, 20, 16)), (0.30, (22, 52, 42)), (0.55, (52, 92, 76)), (0.80, (104, 146, 126)), (1.00, (176, 206, 190))],
    'marble-grey': [(0.00, (14, 13, 20)), (0.30, (32, 30, 42)), (0.55, (56, 53, 70)), (0.80, (92, 88, 108)), (1.00, (140, 136, 156))],
}


def lattice(cells, seed):
    rng = random.Random(seed)
    return [[rng.random() for _ in range(cells)] for _ in range(cells)]


def noise(grid, x, y):
    """Smooth value noise on a grid that wraps, at x, y in [0, 1)."""
    n = len(grid)
    gx, gy = x * n, y * n
    x0, y0 = int(gx) % n, int(gy) % n
    x1, y1 = (x0 + 1) % n, (y0 + 1) % n
    fx, fy = gx - int(gx), gy - int(gy)
    sx, sy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    top = grid[y0][x0] + (grid[y0][x1] - grid[y0][x0]) * sx
    bottom = grid[y1][x0] + (grid[y1][x1] - grid[y1][x0]) * sx
    return top + (bottom - top) * sy


def marble(seed):
    octaves = [lattice(4 << i, seed + i) for i in range(6)]
    speckle = lattice(128, seed + 99)
    out = []
    for py in range(SIZE):
        row = []
        for px in range(SIZE):
            x, y = px / SIZE, py / SIZE
            turb = sum(abs(noise(g, x, y) - 0.5) * 2 / (1 << i) for i, g in enumerate(octaves)) / 1.97
            cloud = sum(noise(g, x, y) / (1 << i) for i, g in enumerate(octaves[:4])) / 1.875
            # Veins: a sine across the tile (a whole number of waves, so it wraps), bent by the turbulence.
            vein = 0.5 + 0.5 * math.sin(2 * math.pi * (2 * x + 1 * y) + turb * 9)
            vein = vein ** 6  # thin bright veins, mostly dark stone between them
            v = 0.55 * cloud + 0.35 * vein + 0.25 * (noise(speckle, x, y) - 0.5) + 0.05
            row.append(min(1, max(0, v)))
        out.append(row)
    return out


def colour(ramp, v):
    for (a, ca), (b, cb) in zip(ramp, ramp[1:]):
        if v <= b:
            t = (v - a) / (b - a)
            return bytes(round(ca[i] + (cb[i] - ca[i]) * t) for i in range(3))
    return bytes(ramp[-1][1])


def png(path, rows):
    raw = b''.join(b'\x00' + b''.join(row) for row in rows)
    chunk = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', SIZE, SIZE, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


if __name__ == '__main__':
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'textures')
    os.makedirs(root, exist_ok=True)
    values = marble(seed=7)
    for name, ramp in RAMPS.items():
        path = os.path.join(root, f'{name}.png')
        png(path, [[colour(ramp, v) for v in row] for row in values])
        print(f'wrote textures/{name}.png')
