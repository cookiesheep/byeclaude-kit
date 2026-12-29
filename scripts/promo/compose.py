"""Encode from lossless plates. No screen recording, attached cover stream or time stretching."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
from sheets import OUT, NAMES


def run(*args):
    subprocess.run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', *args], check=True)


def encode(code, name, small=False):
    folder = OUT/'frames'/code
    frames = json.loads((folder/'frames.json').read_text(encoding='utf-8'))
    assert len(frames)==900
    for idx, f in enumerate(frames):
        path = folder/f'f{idx:04d}.png'
        assert f['f']==idx and hashlib.sha256(path.read_bytes()).hexdigest()==f['sha256']
    assert frames[0]['sha256']==frames[-1]['sha256']
    w,h = (1280,720) if small else (1920,1080)
    rate = '6800k' if small else '10800k'
    if small:
        name += '-720p'
    vf = f'scale={w}:{h}:in_range=full:out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p,setsar=1'
    params = ['-framerate','30','-i',folder/'f%04d.png']
    video = ['-map','0:v:0','-map_metadata','-1','-vf',vf,'-fps_mode','cfr',
        '-c:v','libx264','-threads','8','-preset','slow','-profile:v','high','-level','4.1',
        '-pix_fmt','yuv420p','-b:v',rate,'-g','60','-bf','2','-refs','4',
        '-maxrate','18M','-bufsize','15M','-x264-params','chroma-qp-offset=-3:open-gop=0',
        '-force_key_frames','0,1,2.1,3.2,4.5,6,7.5,12.5,18,22,23.7,26',
        '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv',
        '-passlogfile',folder/name, '-t','30']
    run(*params,*video,'-pass','1','-an','-f','null','-')
    dest = OUT/(name+'.mp4')
    tmp = OUT/(name+'.tmp.mp4')
    run(*params,'-i',OUT/'audio/mix.wav',*video,'-pass','2','-map','1:a:0',
        '-af','volume=-0.8dB','-c:a','aac','-profile:a','aac_low','-ar','48000','-ac','2','-b:a','256k',
        '-movflags','+faststart',tmp)
    tmp.replace(dest)
    print('Encoded',name,dest.stat().st_size,flush=True)


def gif(code, name):
    folder = OUT/'frames'/code
    dest = OUT/(name+'.gif')
    # A single stable palette and transparent deltas keep static ink free of shimmer.
    for w,fps,colors in [(960,15,160),(864,15,144),(800,15,128),(736,15,128),(672,15,112),(640,15,96),(608,12,96),(544,12,80)]:
        filt = (f'fps={fps},scale={w}:-2:flags=lanczos,split[u][v];'
                f'[u]palettegen=max_colors={colors}:reserve_transparent=1:stats_mode=diff[p];'
                '[v][p]paletteuse=dither=none:diff_mode=rectangle')
        run('-framerate','30','-i',folder/'f%04d.png','-filter_complex',filt,
            '-an','-loop','0','-gifflags','+offsetting+transdiff','-final_delay',str(round(100/fps)),dest)
        print('Preview',dest.name,w,fps,dest.stat().st_size,flush=True)
        if dest.stat().st_size < 8_000_000:
            return
    raise RuntimeError('GIF exceeded 8 MB')


if __name__=='__main__':
    mode = sys.argv[1] if len(sys.argv)>1 else 'all'
    assert mode in ('all','mp4','gif','covers','720p')
    for code,name in NAMES.items():
        if mode in ('all','covers'):
            shutil.copyfile(OUT/'cards'/('cover-'+code+'.png'),OUT/(name+'-cover.png'))
            shutil.copyfile(OUT/'frames'/code/'f0115.png',OUT/(name+'-frame.png'))
        if mode in ('all','mp4'):
            encode(code,name)
        if mode in ('all','720p'):
            encode(code,name,small=True)
        if mode in ('all','gif'):
            gif(code,name)
