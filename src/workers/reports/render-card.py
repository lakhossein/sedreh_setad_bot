#!/usr/bin/python3
"""Render a private, aggregate Finto receipt. Stdin JSON, stdout PNG."""

import io
import json
import math
import re
import sys

from render import (
    C, D, I, P, Write, bind, cairo, create, destroy, destroy_surface, fill,
    font_free, font_new, font_size, layout_align, layout_ellipsize, layout_font,
    layout_set, layout_show, layout_single, layout_width, move, pango,
    rect, rgb, unref,
)

from report_fonts import REPORT_FONT, REPORT_FONT_BOLD, new_layout, new_report_context

W, H = 720, 444
MAX_INPUT = 2048
PERSIAN = str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹")
ASCII = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
DATE = re.compile(r"(1[34][0-9]{2})([-/])([0-9]{2})\2([0-9]{2}) ([0-9]{2}):([0-9]{2})(?: تهران)?\Z")

image = bind(cairo, 'cairo_image_surface_create', P, I, I, I)
write_png = bind(cairo, 'cairo_surface_write_to_png_stream', I, P, Write, P)
new_path = bind(cairo, 'cairo_new_path', None, P)
close_path = bind(cairo, 'cairo_close_path', None, P)
arc = bind(cairo, 'cairo_arc', None, P, D, D, D, D, D)
line_to = bind(cairo, 'cairo_line_to', None, P, D, D)
stroke = bind(cairo, 'cairo_stroke', None, P)
line_width = bind(cairo, 'cairo_set_line_width', None, P, D)
line_cap = bind(cairo, 'cairo_set_line_cap', None, P, I)
layout_auto_dir = bind(pango, 'pango_layout_set_auto_dir', None, P, I)


def validated(payload):
    if not isinstance(payload, dict) or set(payload) != {'kind', 'as_of', 'count'}:
        raise ValueError('wrong card fields')
    kind, when, count = (payload[field] for field in ('kind', 'as_of', 'count'))
    if kind not in ('attendance', 'leave') or type(count) is not int or not 0 <= count <= 999_999:
        raise ValueError('wrong card kind or count')
    if not isinstance(when, str) or len(when) > 24:
        raise ValueError('wrong timestamp')
    match = DATE.fullmatch(when.translate(ASCII))
    if not match:
        raise ValueError('wrong timestamp')
    year, _, mo, day, hour, minute = match.groups()
    month = int(mo)
    if not (1 <= month <= 12 and 1 <= int(day) <= (31 if month <= 6 else 30)
            and int(hour) <= 23 and int(minute) <= 59):
        raise ValueError('wrong timestamp')
    return kind, f'{year}/{mo}/{day} · {hour}:{minute}'.translate(PERSIAN), count


def color(hex_value):
    return tuple(int(hex_value[i:i + 2], 16) / 255 for i in (0, 2, 4))


def render(raw):
    kind, when, count = validated(raw)
    leave = kind == 'leave'
    surf = image(0, W, H)  # Cairo's premultiplied ARGB32.
    cr = create(surf)
    context = None

    def ink(hex_value):
        rgb(cr, *color(hex_value))

    def round_box(x, y, w, h, radius, hex_value):
        new_path(cr)
        arc(cr, x + w - radius, y + radius, radius, -math.pi / 2, 0)
        arc(cr, x + w - radius, y + h - radius, radius, 0, math.pi / 2)
        arc(cr, x + radius, y + h - radius, radius, math.pi / 2, math.pi)
        arc(cr, x + radius, y + radius, radius, math.pi, 3 * math.pi / 2)
        close_path(cr)
        ink(hex_value)
        fill(cr)

    def disc(x, y, radius, hex_value):
        new_path(cr)
        arc(cr, x, y, radius, 0, 2 * math.pi)
        ink(hex_value)
        fill(cr)

    def rule(points, hex_value, weight=2):
        new_path(cr)
        move(cr, *points[0])
        for point in points[1:]:
            line_to(cr, *point)
        ink(hex_value)
        line_width(cr, weight)
        line_cap(cr, 1)
        stroke(cr)

    def label(words, x, y, w, size, hex_value, bold=False, align=2):
        layout = new_layout(context)
        font = font_new(REPORT_FONT_BOLD if bold else REPORT_FONT)
        font_size(font, size * 1024)
        layout_font(layout, font)
        font_free(font)
        layout_auto_dir(layout, 0)
        layout_align(layout, align)
        layout_width(layout, w * 1024)
        layout_single(layout, 1)
        layout_ellipsize(layout, 3)
        layout_set(layout, words.encode('utf-8'), -1)
        ink(hex_value)
        move(cr, x, y)
        layout_show(cr, layout)
        unref(layout)

    def stamp(x, y, stroke_color, disc_color):
        disc(x, y, 62, disc_color)
        if leave:
            new_path(cr)
            arc(cr, x, y, 27, 0, 2 * math.pi)
            ink(stroke_color)
            line_width(cr, 3.5)
            stroke(cr)
            rule([(x, y - 14), (x, y + 1), (x + 13, y + 7)], stroke_color, 4)
        else:
            rule([(x - 23, y + 1), (x - 8, y + 16), (x + 25, y - 18)], stroke_color, 5)

    try:
        context = new_report_context(cr)
        ink('F2F6F3')
        rect(cr, 0, 0, W, H)
        fill(cr)
        round_box(23, 25, 674, 399, 28, 'E5EDE7')
        round_box(23, 20, 674, 399, 28, 'FFFFFF')

        round_box(43, 39, 634, 113, 23, '124435')
        round_box(61, 58, 102, 32, 16, '245845')
        label('فینتو', 61, 56, 102, 17, 'EAF5EC', True, 1)
        label('سدره ستاد', 247, 50, 404, 17, 'C0DCC9', True)
        label('مرخصی‌های معلق' if leave else 'تأیید تردد', 170, 83, 481, 33, 'FFFFFF', True)

        round_box(43, 167, 634, 163, 22, 'EDF4F0')
        stamp(133, 248, '3A665A' if leave else '156548', 'DCECE4' if leave else 'D3EDDE')
        label(str(count).translate(PERSIAN), 237, 173, 413, 66, '174F3C', True)
        label('درخواست مرخصی در انتظار بررسی' if leave else 'درخواست تردد تأییدشده',
              200, 256, 452, 23, '20473A', True)
        label('مرخصی‌ها فقط نمایش داده می‌شوند.' if leave else 'این شمارش، وضعیت ثبت‌شده را نشان می‌دهد.',
              200, 294, 452, 15, '456356')

        rule([(56, 352), (663, 352)], 'E4EBE6', 1)
        disc(651, 383, 4, '408267')
        label('زمان ثبت داده‌ها · تهران', 359, 367, 280, 17, '456356')
        # Keep the date, then time, in their original order within the RTL card.
        label(f'\u2066{when}\u2069', 55, 367, 298, 19, '174F3C', True, 0)

        buf = io.BytesIO()

        @Write
        def write(_, data, size):
            try:
                buf.write(C.string_at(data, size))
                return 0
            except OSError:
                return 11

        if write_png(surf, write, None) != 0:
            raise RuntimeError('PNG encoding failed')
        return buf.getvalue()
    finally:
        if context:
            unref(context)
        destroy(cr)
        destroy_surface(surf)


def unique_pairs(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate card fields')
    return obj


def main():
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            raise ValueError('oversized card request')
        payload = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_pairs)
        png = render(payload)
    except (ValueError, UnicodeError, RuntimeError):
        print('Could not render card: invalid summary data or rendering failure.', file=sys.stderr)
        return 2
    sys.stdout.buffer.write(png)
    return 0


if __name__ == '__main__':
    sys.exit(main())
