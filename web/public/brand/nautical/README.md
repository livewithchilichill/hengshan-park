# Nautical Palette Marks

The palette marks are generated in the private design workspace from local VI sources before publication; those generator sources are not part of this repository. The desktop globe uses the `depth` orbit (77 x 22, -24 degrees) at 64-111 px; the `open` icon drawing is reserved for device icons. The Passport surface embeds its favicon during the brand asset build.

| Output | Source draft | Five-slot order |
| --- | --- | --- |
| `bad-aqua.svg` | `mark-small-d.svg` | `#0c3259`, `#4787ca`, `#eef6ff`, `#3e7fc4`, `#f09d18` |
| `bon-voyage.svg` | `mark-small-a.svg` | `#0f2a3d`, `#52839b`, `#f5ecd7`, `#638660`, `#b8893a` |
| `ahead-flank.svg` | `mark-small-c.svg` | `#0c2536`, `#487f9e`, `#e6eef2`, `#4f87a6`, `#e3b04b` |
| `*-simple.svg` | `mark-simple-{d,a,c}.svg` | Simple globe (`24-63 px`) |
| `*-glyph.svg` | `mark-glyph-{d,a,c}.svg` | Glyph (`16-23 px`) |
| `mono-line.svg` | `mark-mono-line.svg` | L2 monochrome crescent line mark (CSS mask) |

Consumers select the file from the resolved palette. No runtime dot-map engine, experimental variants or CJK font slices belong in this directory.
