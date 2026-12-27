"""A private Persian font map for the bot's generated report graphics."""

import os
from pathlib import Path

from render import C, I, P, S, bind, pango, pc, unref

_FONT_DIR = Path(__file__).resolve().parents[3] / 'fonts' / 'parastoo'
REPORT_FONT = b'Parastoo Print'
REPORT_FONT_BOLD = b'Parastoo Print Bold'
_CAIRO_FONT_TYPE_FT = 1
_PANGO_DIRECTION_RTL = 1

_fc = C.CDLL('libfontconfig.so.1')
_pango_ft = C.CDLL('libpangoft2-1.0.so.0')
_config_new = bind(_fc, 'FcConfigCreate', P)
_config_add = bind(_fc, 'FcConfigAppFontAddFile', I, P, S)
_config_build = bind(_fc, 'FcConfigBuildFonts', I, P)
_config_free = bind(_fc, 'FcConfigDestroy', None, P)
_font_map_new = bind(pc, 'pango_cairo_font_map_new_for_font_type', P, I)
_font_map_config = bind(_pango_ft, 'pango_fc_font_map_set_config', None, P, P)
_font_map_context = bind(pango, 'pango_font_map_create_context', P, P)
_context_update = bind(pc, 'pango_cairo_update_context', None, P, P)
_context_dir = bind(pango, 'pango_context_set_base_dir', None, P, I)
_context_lang = bind(pango, 'pango_context_set_language', None, P, P)
_language = bind(pango, 'pango_language_from_string', P, S)
new_layout = bind(pango, 'pango_layout_new', P, P)


def new_report_context(cr):
    """Return a Pango context whose only fonts are the two vendored faces.

    The caller must unref the context. Neither the system font configuration
    nor the default Pango map changes; an absent font fails the image render
    instead of silently substituting a different font.
    """
    config = _config_new()
    if not config:
        raise RuntimeError('Could not create report font configuration.')
    font_map = None
    try:
        for style in ('Regular', 'Bold'):
            filename = os.fsencode(_FONT_DIR / ('Parastoo-Print.ttf' if style=='Regular' else 'Parastoo-Print-Bold.ttf'))
            if not _config_add(config, filename):
                raise RuntimeError('Could not load bundled report font.')
        if not _config_build(config):
            raise RuntimeError('Could not build report font configuration.')
        font_map = _font_map_new(_CAIRO_FONT_TYPE_FT)
        if not font_map:
            raise RuntimeError('Could not create report font map.')
        _font_map_config(font_map, config)
        context = _font_map_context(font_map)
        if not context:
            raise RuntimeError('Could not create report text context.')
        _context_update(cr, context)
        _context_dir(context, _PANGO_DIRECTION_RTL)
        _context_lang(context, _language(b'fa'))
        return context
    finally:
        if font_map:
            unref(font_map)
        _config_free(config)
