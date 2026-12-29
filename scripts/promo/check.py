"""Validate *decoded* delivery files and timing against the source plates and mono PCM."""
import hashlib
import json
import re
import subprocess
from pathlib import Path
import numpy as np
from scipy import signal
from PIL import Image
from sheets import NAMES, OUT, FRAMES

FPS = 30
SAMPLES = 48000
SLATE = json.loads((OUT/'audio/timing-qa.json').read_text(encoding='utf-8'))
CUES = json.loads(Path(__file__).with_name('cues.json').read_text(encoding='utf-8'))
CMD = ['ffmpeg','-y','-hide_banner','-nostats','-v','error']


def probe(path):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',path]))


def decoded(path):
    return np.frombuffer(subprocess.check_output(CMD+['-i',path,'-vn','-ac','1','-ar','48000','-f','f32le','-']),dtype='<f4')


def quality(path,code,w,h):
    # Compare both native luma and a 390 px feed. Check all frames, including the transitions.
    original = OUT/'frames'/code/'f%04d.png'
    out = []
    for width,height in [(w,h),(390,220)]:
        norm = f'scale={width}:{height}:flags=lanczos+accurate_rnd+full_chroma_int:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1'
        vf = f'[0:v]{norm}[ref];[1:v]{norm}[result];[ref][result]ssim=stats_file=-'
        text = subprocess.check_output(CMD+['-framerate','30','-i',original,'-i',path,'-an','-lavfi',vf,'-f','null','-'],text=True)
        results = [float(i) for i in re.findall(r'\bY:([\d.]+)',text)]
        assert len(results)==900 and min(results)>.92, (len(results),min(results))
        out.append({'size':[width,height],'frames':len(results),'mean_y':round(float(np.mean(results)),6),
                    'min_y':min(results),'worst_frame':int(np.argmin(results))})
    return out


def audio(path,ref):
    stream = decoded(path)[:len(ref)]
    assert len(stream)==len(ref)==30*SAMPLES
    cue_offsets = []
    for item in SLATE['events']:
        f = item['frame']
        s = item['sample']
        assert f*1600==s
        if s==0:
            continue
        pcm = ref[s:s+3600].astype('float64')
        clip = stream[s-1200:s+4800].astype('float64')
        lag = int(np.argmax(signal.correlate(clip,pcm,mode='valid')))-1200
        cue_offsets.append(lag)
    assert max(map(abs,cue_offsets))<48, 'Audio drift over 1 ms'
    corr = float(np.corrcoef(ref,stream)[0,1])
    assert corr>.97
    result = subprocess.run(['ffmpeg','-y','-hide_banner','-nostats','-i',path,'-vn','-af',
        'loudnorm=I=-14:TP=-1.5:LRA=9:print_format=json','-f','null','-'],text=True,capture_output=True,check=True)
    m=json.loads(re.search(r'\{[^}]*"input_i".*?\}',result.stderr,re.S).group())
    assert -15.5<float(m['input_i'])<-12.5 and float(m['input_tp'])<=-1
    return {'lufs':m['input_i'],'peak_dbtp':m['input_tp'],'correlation':round(corr,6),
            'windows':len(cue_offsets),'max_abs_lag_samples':max(map(abs,cue_offsets))}


def verify_video(code,name,w,h,ref):
    path = OUT/(name+'.mp4')
    info = probe(path)
    v,a = info['streams']
    assert (v['width'],v['height'],v['sample_aspect_ratio'],v['r_frame_rate'],int(v['nb_frames']))==(w,h,'1:1','30/1',900)
    assert (v['codec_name'],v['profile'],v['pix_fmt'],v['color_space'],v['color_range'])==('h264','High','yuv420p','bt709','tv')
    assert (a['codec_name'],a['profile'],a['sample_rate'],a['channels'])==('aac','LC','48000',2)
    assert 5_000_000<=int(v['bit_rate'])<24_000_000 and int(a['bit_rate'])>=128000
    for s in [v,a]:
        assert float(s['start_time'])==0 and float(s['duration'])==30
    raw=path.read_bytes()
    assert 0<raw.find(b'moov')<raw.find(b'mdat')
    timing=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0',
        '-show_entries','frame=best_effort_timestamp_time,key_frame','-of','json',path]))['frames']
    assert len(timing)==900
    for i,frame in enumerate(timing):
        assert abs(float(frame['best_effort_timestamp_time'])-i/30)<.000001
    for f in [*CUES['warnings'],*CUES['cuts'],CUES['stamp']]:
        assert timing[f]['key_frame']==1
    frames = json.loads((OUT/'frames'/code/'frames.json').read_text(encoding='utf-8'))
    assert frames[0]['sha256']==frames[899]['sha256']
    assert not any(x['overflow'] for x in frames if x['f']<660 or x['f']>680)
    for f in [*CUES['warnings'],*CUES['cuts'][1:],*CUES['stickers'],CUES['stamp']]:
        assert frames[f]['sha256']!=frames[f-1]['sha256'], f
    return {'file':path.name,'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest(),'size':[w,h],
        'fps':30,'frames':900,'duration':30,'format':'H.264 High / yuv420p / BT.709 / AAC LC 48k stereo / faststart',
        'bit_rate':int(v['bit_rate']),'audio_rate':int(a['bit_rate']),
        'audio':audio(path,ref),'ssim':quality(path,code,w,h)}


def check():
    ref = decoded(OUT/'audio/mix.wav')
    report={'video':[],'gifs':[],'images':{},'contact_frames':FRAMES}
    for code,name in NAMES.items():
        for w,h,suffix in [(1920,1080,''),(1280,720,'-720p')]:
            info=verify_video(code,name+suffix,w,h,ref)
            report['video'].append(info)
            print(info,flush=True)
        path=OUT/(name+'.gif')
        info=probe(path)['streams'][0]
        assert path.stat().st_size<8000000 and abs(float(info['duration'])-30)<.05
        with Image.open(path) as gif:
            assert gif.info['loop']==0 and gif.n_frames>=360
            report['gifs'].append({'file':path.name,'size':gif.size,'bytes':path.stat().st_size,'frames':gif.n_frames,
                                    'duration':info['duration'],'loop':gif.info['loop']})
    for path in sorted((OUT/'cards').glob('*.png')):
        with Image.open(path) as im:
            if path.name.startswith('cover'):
                assert im.size==(1920,1080)
            else:
                assert ('%dx%d'%im.size) in path.name
            if path.name.startswith('github-'):
                assert path.stat().st_size<1000000
            report['images'][path.name]=im.size
            im.verify()
    assert len(report['images'])==11
    for code, name in NAMES.items():
        # The thumbnail, cold open, select-frame still and actual warning plate must agree.
        files = [OUT/(name+'-cover.png'), OUT/(name+'-frame.png'), OUT/'cards'/('cover-'+code+'.png'),
                 OUT/'frames'/code/'f0000.png', OUT/'frames'/code/'f0115.png']
        with Image.open(files[0]) as thumb:
            assert all(Image.open(p).convert('RGB').tobytes() == thumb.convert('RGB').tobytes() for p in files[1:])
        for tail in ['','-phone']:
            with Image.open(OUT/f'final-{code}{tail}.png') as im:
                im.verify()
    (OUT/'delivery-qa.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    print('PASS 4 streams, 2 GIFs, 11 posters and covers, 4 contact sheets')


if __name__=='__main__':
    check()
