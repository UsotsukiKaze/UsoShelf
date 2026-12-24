"""Small per-pixel-alpha splash, independent of the main WebView."""
from __future__ import annotations

import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import struct
import threading
import time

from PIL import Image, ImageDraw


def _frame(logo: Image.Image, size: int, elapsed: float) -> Image.Image:
    # Supersample the fine moving edges on both standard and high-DPI monitors.
    canvas = Image.new("RGBA", (size * 2, size * 2))
    pen = ImageDraw.Draw(canvas)
    for inset, speed, sweep, color, width in (
        (0.12, 260, 105, (255, 175, 102, 255), 0.018),
        (0.045, -174, 70, (255, 218, 165, 240), 0.011),
    ):
        d = round(size * 2 * inset)
        box = (d, d, size * 2 - d, size * 2 - d)
        angle = elapsed * speed - 90
        pen.ellipse(box, outline=(134, 100, 71, 75), width=max(1, size // 65))
        pen.arc(box, angle, angle + sweep, fill=color, width=max(2, round(size * 2 * width)))
    frame = canvas.resize((size, size), Image.Resampling.LANCZOS)
    offset = (size - logo.width) // 2
    frame.alpha_composite(logo, (offset, offset))
    return frame


def animate(path: Path, stop: threading.Event, deadline: float) -> None:
    user, gdi = c.WinDLL("user32"), c.WinDLL("gdi32")
    ptr = c.c_void_p
    user.CreateWindowExW.restype = gdi.CreateCompatibleDC.restype = ptr
    gdi.CreateDIBSection.restype = gdi.SelectObject.restype = ptr
    # Even dimensions keep the logo and both rings on the same pixel center.
    size = 2 * round(74 * getattr(user, "GetDpiForSystem", lambda: 96)() / 96)
    pos = w.POINT((user.GetSystemMetrics(0) - size) // 2, (user.GetSystemMetrics(1) - size) // 2)
    origin, bounds = w.POINT(0, 0), w.SIZE(size, size)
    blend = (c.c_ubyte * 4)(0, 0, 255, 1)  # AC_SRC_OVER, per-pixel alpha
    with Image.open(path) as image:
        side = 2 * round(size * .33)
        logo = image.convert("RGBA").resize((side, side), Image.Resampling.LANCZOS)
    # Layered tool window, click-through, never takes keyboard focus.
    flags = 0x80000 | 0x80 | 0x20 | 0x08000000 | 0x8
    hwnd = ptr(user.CreateWindowExW(flags, "STATIC", "", 0x80000000, pos.x, pos.y,
                                   size, size, None, None, None, None))
    if not hwnd:
        raise c.WinError()
    dc = ptr(gdi.CreateCompatibleDC(None))
    pixels = ptr()
    header = struct.pack("<IiiHH24x", 40, size, -size, 1, 32)
    bitmap = ptr(gdi.CreateDIBSection(dc, header, 0, c.byref(pixels), None, 0))
    previous = ptr(gdi.SelectObject(dc, bitmap))
    try:
        if not (dc and bitmap and previous and pixels):
            raise c.WinError()
        start = time.monotonic()
        message = w.MSG()
        shown = False
        while not stop.is_set() and time.monotonic() < deadline:
            frame = _frame(logo, size, time.monotonic() - start)
            data = frame.convert("RGBa").tobytes("raw", "BGRa")
            c.memmove(pixels, data, len(data))
            if not user.UpdateLayeredWindow(hwnd, None, c.byref(pos), c.byref(bounds), dc,
                                            c.byref(origin), 0, c.byref(blend), 2):
                raise c.WinError()
            if not shown:
                user.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE
                shown = True
            while user.PeekMessageW(c.byref(message), None, 0, 0, 1):
                user.DispatchMessageW(c.byref(message))
            stop.wait(1 / 40)
    finally:
        gdi.SelectObject(dc, previous)
        gdi.DeleteObject(bitmap)
        gdi.DeleteDC(dc)
        user.DestroyWindow(hwnd)
