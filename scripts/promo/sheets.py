"""Build print and phone proofs from individual frames or from the final H.264 streams."""
from pathlib import Path
import subprocess
import sys
import io
from PIL import Image, ImageDraw, ImageFont

OUT = Path('output/promo')
NAMES = {'en': 'byeclaude-x-en', 'zh': 'byeclaude-cn'}
FRAMES = [0, 24, 45, 78, 116, 134, 135, 139, 143, 165, 180, 207, 262, 287, 316, 352, 405, 440, 515, 575, 601, 646, 687, 711, 741, 809, 857, 897]


def sheet(images, dest, w=480, cols=3):
    padding, band = 12, 26
    heights = [round(w * im.height / im.width) for _, im in images]
    rows = [max(heights[i:i+cols]) for i in range(0,len(heights),cols)]
    canvas = Image.new('RGB', ((w+padding)*cols+padding, sum(rows)+(band+padding)*len(rows)+padding), '#21211f')
    draw = ImageDraw.Draw(canvas)
    for i, (title, im) in enumerate(images):
        x = padding + (i % cols) * (w + padding)
        h = rows[i // cols]
        y = padding + sum(rows[:i // cols]) + (i // cols)*(band + padding)
        scaled = im.resize((w, heights[i]), Image.Resampling.LANCZOS)
        canvas.paste(scaled, (x, y))
        draw.rectangle((x, y+h+7, x+11, y+h+18), '#ff5425')
        draw.text((x+21, y+h+4), title, fill='#fff6df', font=ImageFont.load_default(size=15))
    canvas.save(dest)


def decoded(lang):
    path = OUT / (NAMES[lang]+'.mp4')
    filt = 'select='+ '+'.join('eq(n\\,'+str(n)+')' for n in FRAMES)
    buf = subprocess.check_output(['ffmpeg', '-y', '-hide_banner', '-v', 'error', '-i', path,
        '-vf',filt,'-fps_mode','passthrough','-c:v','png','-f','image2pipe','-'])
    frames = buf.split(b'\x89PNG\r\n\x1a\n')[1:]
    assert len(frames)==len(FRAMES)
    return [(n, Image.open(io.BytesIO(b'\x89PNG\r\n\x1a\n'+a))) for n,a in zip(FRAMES,frames)]


if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv)>1 else 'review'
    if mode=='cards':
        shots = [(p.stem,Image.open(p)) for p in sorted((OUT/'cards').glob('*.png'))]
        sheet(shots, OUT/'cards-proof.png', 670, 2)
        sheet(shots, OUT/'cards-phone.png', 390, 2)
    else:
        for code in NAMES:
            pairs = decoded(code) if mode=='final' else [(int(p.stem[1:]),Image.open(p)) for p in sorted((OUT/mode/code).glob('f[0-9][0-9][0-9][0-9].png'))]
            images = [(f'{code.upper()}   /   {n/30:05.2f} s     +    F{n:03d}',im) for n,im in pairs]
            sheet(images, OUT/f'{mode}-{code}.png', 512 if mode=='final' else 444, 4 if mode=='final' else 3)
            sheet(images, OUT/f'{mode}-{code}-phone.png', 390, 3)
