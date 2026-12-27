# Parastoo for report images

The unmodified Print Regular and Bold desktop fonts here are from the
[Parastoo v2.0.1 release](https://github.com/rastikerdar/parastoo-font/releases/tag/v2.0.1)
(`print/Parastoo-Print.ttf`, `print/Parastoo-Print-Bold.ttf`).
Copyright 2015 Saber Rastikerdar; see the
[SIL Open Font License 1.1](OFL.txt).

| File | SHA-256 |
|---|---|
| Parastoo-Print.ttf | `6c2e18f9ca8e085ffc43068f3a38136867d0c623117b021ed5055295c3e3c4ea` |
| Parastoo-Print-Bold.ttf | `7efbde52c1cc3b7a6b27dd2902f53c1ffca422d2be7c7545354804a65e3b4d8c` |

`src/workers/reports/report_fonts.py` loads these files through Cairo,
Pango and Fontconfig. There is no global font install or runtime download.
These fonts do not change the original downloads from Finto.
