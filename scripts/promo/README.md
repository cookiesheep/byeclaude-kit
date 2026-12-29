# Ask First · ByeClaude Kit

The two 30-second cuts share `cues.json`, one original instrumental score and the screen-print shapes from the project. The protest strips ask about three categories in [Anthropic’s description of its December 2026 Desktop test](https://support.claude.com/en/articles/19289096-removing-a-fraud-prevention-test-from-claude). That test is over. The strips do not describe findings on the viewer’s computer. The terminal scene demonstrates migration separately. The example uses a synthetic troubleshooting thread with local command results. No transcript from a real account is needed.

## Build away from the CLI

Run from the repo root. The press tools are separate from the npm package. Use an existing local environment with Node 24, Codex CLI, Playwright and Chrome, Python 3.11+ with NumPy, SciPy and Pillow, and FFmpeg with libx264, AAC and ffprobe. The verified run used Python 3.12, Pillow 12.2, NumPy 1.26, SciPy 1.13 and FFmpeg 8.1.1. Keep Python assertions enabled.

- Set `PLAYWRIGHT_PATH` to your local Playwright module directory if it is outside Node's normal lookup. `PROMO_BROWSER` defaults to `chrome`.
- Set `PROMO_FONTS` to a read-only directory containing the variable TTFs `Inter-VF.ttf`, `NotoSansSC-VF.ttf`, `NotoSerifSC-VF.ttf` and `JetBrainsMono-VF.ttf`.
- Place [Anton-Regular.ttf](https://github.com/google/fonts/blob/main/ofl/anton/Anton-Regular.ttf) and its [OFL](https://github.com/google/fonts/blob/main/ofl/anton/OFL.txt) under `output/promo/resources/`. The renderer checks the font's SHA-256 digest before launching. Keep the fonts outside the distribution.
- Use a clean `output/promo/` the first time. Save any previous cuts separately before rebuilding. No command here uploads or publishes anything.

```sh
npm run build
node scripts/promo/fixture.mjs
node scripts/promo/render.mjs review
python -B scripts/promo/sheets.py review
node scripts/promo/render.mjs cards
python -B scripts/promo/sheets.py cards
python -B scripts/promo/score.py
node scripts/promo/render.mjs full
python -B scripts/promo/compose.py
python -B scripts/promo/sheets.py final
python -B scripts/promo/check.py
python -B scripts/promo/bundle.py
```

The fixture creates an isolated temporary home and checks two turns via the Codex app server. It does not send the draft prompt. The first run writes `proof/evidence.json`. Repeating the fixture writes `proof/repeat-evidence.json` to avoid silently changing the basis of the published demo. Inspect the receipt and timing before choosing an example. If the recorded apply takes 10 seconds or more, remove or revise the small-demo timing claim in both languages before making new cards.

## Verify the cut

- `copy.js` owns the bilingual lines. `press.js` measures ink bounds. `film.js`, `impact.js`, `receipt.js` and `cards.js` draw the deterministic SVG plates. No desktop capture, official UI assets, external samples or voice tracks.
- Inspect the phone and desktop proofs. `node scripts/promo/render.mjs review en 0,115,135,143,180,711` renders individual stills. The selected cover appears both at the cold open and at 3.83 seconds. Frame 135 is the punch, 180 the reply, 711 the receipt stamp.
- `check.py` checks the decoded frames, mobile scaling, sample offsets, keyframes, loop, cover, GIF budget and contact sheets. A beat is 0.48 seconds. Each frame is exactly 1,600 audio samples. The sticker hits use integer picture frames.
- `output/promo/index.html` plays the videos offline and lists downloadable artwork. Extract the whole `byeclaude-press.zip` before opening it. `bundle.py` includes only the approved media, player, credits and checksums. Never share the entire production directory.
- The end card assumes the public CLI is available. Verify the registry and the actual package before using the cut as a public launch announcement.
