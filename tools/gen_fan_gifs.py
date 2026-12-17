"""
生成风机工况三态 GIF（纯标准库，无 Pillow 依赖）。
  fan-run.gif   运行：叶片匀速旋转，青绿配色
  fan-stop.gif  停止：静止灰蓝叶片
  fan-fault.gif 故障：红色闪烁 + 缓慢旋转
用法：python tools/gen_fan_gifs.py
"""
import math
import os
import struct

SIZE = 72
FRAME_COUNT = {"run": 12, "stop": 1, "fault": 8}
DELAY = {"run": 8, "stop": 10, "fault": 12}  # 1/100 秒

# 索引调色板：0=透明背景
PALETTE = [
    (4, 16, 31),      # 0 transparent
    (223, 246, 255),  # 1 亮白
    (143, 230, 255),  # 2 青
    (57, 169, 255),   # 3 蓝
    (99, 216, 176),   # 4 绿
    (255, 74, 85),    # 5 红
    (255, 179, 184),  # 6 浅红
    (120, 160, 195),  # 7 灰蓝
    (30, 100, 170),   # 8 深蓝
    (10, 40, 80),     # 9 深底
    (180, 240, 220),  # 10 浅绿
    (60, 120, 170),   # 11 中蓝
    (255, 197, 65),   # 12 黄
    (40, 70, 105),    # 13 暗灰蓝
    (110, 220, 255),  # 14 亮青
    (255, 120, 130),  # 15 中红
]
MIN_CODE_SIZE = 4  # 16 色


def render(angle: float, state: str, phase: int) -> list[int]:
    px = [0] * (SIZE * SIZE)
    c = (SIZE - 1) / 2
    ring = {"run": 14, "stop": 7, "fault": 5}[state]
    blade_main = {"run": 1, "stop": 11, "fault": 6}[state]
    blade_edge = {"run": 10, "stop": 13, "fault": 15}[state]
    hub = {"run": 3, "stop": 7, "fault": 5}[state]
    # 故障态隔帧变暗，形成闪烁
    dim = state == "fault" and phase % 2 == 1

    for y in range(SIZE):
        for x in range(SIZE):
            dx, dy = x - c, y - c
            r = math.hypot(dx, dy)
            theta = math.atan2(dy, dx)
            idx = 0
            if 30 <= r <= 33:
                idx = ring if not dim else 9
            elif 27 <= r < 30:
                idx = 8 if not dim else 9
            elif 6 <= r <= 25:
                rel = (theta - angle) % (2 * math.pi / 3)
                # 扇叶：靠外侧变宽，形成弧叶轮廓
                width = 0.34 + 0.26 * (r - 6) / 19
                if rel < width:
                    idx = blade_edge if (rel > width - 0.13 or r > 22) else blade_main
                    if dim:
                        idx = 9
            if r <= 5.5:
                idx = 1 if not dim else 9
            elif 5.5 < r <= 7:
                idx = hub if not dim else 9
            px[y * SIZE + x] = idx
    return px


def lzw_uncompressed(pixels: list[int]) -> bytes:
    """GIF 允许「clear code + 逐像素 literal」的未压缩 LZW 流；定期 clear 固定码宽。"""
    clear, eoi, width = 1 << MIN_CODE_SIZE, (1 << MIN_CODE_SIZE) + 1, MIN_CODE_SIZE + 1
    bits: list[int] = []

    def emit(code: int) -> None:
        for i in range(width):
            bits.append((code >> i) & 1)

    emit(clear)
    for i, p in enumerate(pixels):
        emit(p)
        if (i + 1) % 10 == 0:
            emit(clear)  # 在字典码宽增长前重置
    emit(eoi)
    data = bytearray()
    for i in range(0, len(bits), 8):
        b = 0
        for j, bit in enumerate(bits[i:i + 8]):
            b |= bit << j
        data.append(b)
    out = bytearray([MIN_CODE_SIZE])
    for i in range(0, len(data), 255):
        chunk = data[i:i + 255]
        out.append(len(chunk))
        out += chunk
    out.append(0)
    return bytes(out)


def build_gif(state: str) -> bytes:
    out = bytearray(b"GIF89a")
    out += struct.pack("<HH", SIZE, SIZE)
    out += bytes([0x80 | 0x03, 0, 0])  # GCT flag + 16 色(2^(3+1))
    for rgb in PALETTE:
        out += bytes(rgb)
    # NETSCAPE2.0 无限循环
    out += b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00"
    n = FRAME_COUNT[state]
    for phase in range(n):
        angle = (2 * math.pi * phase / n) if state != "stop" else 0.35
        out += b"\x21\xf9\x04\x09" + struct.pack("<H", DELAY[state]) + b"\x00\x00"  # GCE, 透明索引 0
        out += b"\x2c" + struct.pack("<HHHH", 0, 0, SIZE, SIZE) + b"\x00"
        out += lzw_uncompressed(render(angle, state, phase))
    out += b"\x3b"
    return bytes(out)


def main() -> None:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    dest = os.path.join(root, "frontend", "src", "assets", "fan")
    os.makedirs(dest, exist_ok=True)
    for state in ("run", "stop", "fault"):
        data = build_gif(state)
        path = os.path.join(dest, f"fan-{state}.gif")
        with open(path, "wb") as f:
            f.write(data)
        print(f"{path}  {len(data)} bytes  frames={FRAME_COUNT[state]}")


if __name__ == "__main__":
    main()
