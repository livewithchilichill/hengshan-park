# Nautical Fonts

These three Latin variable fonts are self-hosted under the SIL Open Font License 1.1. Fraunces loads locally first to retain `opsz`, `wght`, `SOFT`, and `WONK`. Atkinson and Chivo load from `fonts.gstatic.cn` first and fall back to their local copies. See `DESIGN.md` §3.1.

| File | Family | Approved use |
| --- | --- | --- |
| `fraunces-latin-full-normal.woff2` | Fraunces | Headings, city names and “Live with”; `SOFT 100` |
| `atkinson-hyperlegible-next-latin-wght-normal.woff2` | Atkinson Hyperlegible Next | Body, controls, labels and navigation |
| `chivo-mono-latin-wght-normal.woff2` | Chivo Mono | Coordinates, ratios, timestamps and statistics with tabular numerals |

The Atkinson Hyperlegible Next and Chivo Mono files and licenses were copied from the read-only Nautical design source. The Fraunces OFL text was downloaded from the official Google Fonts repository at `google/fonts/ofl/fraunces/OFL.txt`.

Noto Sans SC / Noto Serif SC use CDN-only unicode ranges before local system fallbacks. Do not bundle the draft CJK slice sets. Run `node others/scripts/brand/build-webfonts.mjs --offline` at repository root to regenerate all three surfaces using the pinned CDN URLs. `npm run check:brand` checks their consistency and the embedded Passport assets.
