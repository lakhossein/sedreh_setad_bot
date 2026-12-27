# Vazirmatn for report images

The unmodified Regular and Bold desktop fonts here are from the
[Vazirmatn v33.003 release](https://github.com/rastikerdar/vazirmatn/releases/tag/v33.003)
at commit [83629f877e8f084cc07b47030b5d3a0ff06c76ec](https://github.com/rastikerdar/vazirmatn/tree/83629f877e8f084cc07b47030b5d3a0ff06c76ec/fonts/ttf).
Copyright 2015 The Vazirmatn Project Authors. See [AUTHORS.txt](AUTHORS.txt)
and the [SIL Open Font License 1.1](OFL.txt). The upstream full faces
incorporate Latin glyphs and data from
[Roboto Classic v3.004](https://github.com/googlefonts/roboto-3-classic/tree/3852c00a1d483bf044d62d0c885daf57355027a6).
For that component see the upstream [Roboto authors](Roboto-AUTHORS.txt)
and [Apache License 2.0](Roboto-LICENSE.txt).

| File | SHA-256 |
| --- | --- |
| Vazirmatn-Regular.ttf | `b69fd4c680b8f3f225feabcc655a2c585d97627b8f5f5c0f9985e894069f3a56` |
| Vazirmatn-Bold.ttf | `f635fdbea28f265de395ba83b4b1570dcf2f58d13c65469e61903b1c2d2ae723` |

Keep this directory beside the application code. The report-card renderer
uses these files through Cairo, Pango and Fontconfig. On Debian/Ubuntu, the
extra library names are `libpangoft2-1.0-0` and `libfontconfig1` (commonly
installed with Cairo/Pango). There is no global font install or runtime
download. These fonts do not change the original downloads from Finto.
