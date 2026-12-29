"""Publish nothing. Assemble a local, allowlisted screening folder and ZIP after check.py."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_STORED

from sheets import OUT, NAMES


def sha(content):
    return hashlib.sha256(content).hexdigest()


def bundle():
    report = json.loads((OUT / 'delivery-qa.json').read_text(encoding='utf-8'))
    videos = {v['file']: v['sha256'] for v in report['video']}
    assert set(videos) == {n + s for n in NAMES.values() for s in ('.mp4', '-720p.mp4')}
    assert all(v['audio']['max_abs_lag_samples'] < 48 and v['frames'] == 900 for v in report['video'])
    paths = [
        'cards/github-social-preview-1280x640.png',
        'cards/x-receipt-showcase-1200x1350.png',
        'cards/x-receipt-showcase-1200x1500.png',
    ]
    for lang, stem in NAMES.items():
        paths.extend(stem + ext for ext in ('.mp4', '-720p.mp4', '.gif', '-cover.png', '-frame.png'))
        paths.extend('cards/' + card + '-' + lang + '.png' for card in
                     ('x-counterpunch-1920x1080', 'x-before-after-1600x900', 'x-desktop-audit-1600x900'))
    assert len(paths) == len(set(paths)) == 19
    index = Path(__file__).with_name('screening.html').read_bytes()
    (OUT / 'index.html').write_bytes(index)
    notes = """ByeClaude Kit  /  MY PC. ASK FIRST.
Extract the whole archive. Open index.html in a local browser, or play the MP4s directly.
完整解压后可离线打开 index.html，或直接播放 MP4。中文片名后缀为 cn，英文为 x-en。

Each cut runs 30 seconds at 30 fps. H.264, AAC stereo. Choose the 720p file for smaller players.
The cover and opening frame match. All three questions reappear at 3.83 seconds.
Independent project. No affiliation with Anthropic. The questions refer to an ended Claude Desktop test.
Data varied by device. An installation file alone cannot establish that the check ran or that anything was sent.
封条引用的三类信息来自 Anthropic 对已结束的桌面端测试的说明。各设备涉及的信息不同，文件存在本身无法证明运行或外传。
https://support.claude.com/en/articles/19289096-removing-a-fraud-prevention-test-from-claude
The cart example is a synthetic conversation with actual local test results.
Only a local demonstration is timed. No universal performance guarantee is intended.

Original artwork, 125 BPM instrumental score and synthesized effects by ByeClaude Kit.
Typeset with Anton, Inter, JetBrains Mono, Noto Sans SC and Noto Serif SC.
The archive contains final media, no font binaries or third-party sound recordings.
https://github.com/cookiesheep/byeclaude-kit
"""
    (OUT / 'CREDITS.txt').write_text(notes, encoding='utf-8', newline='\n')
    paths.extend(['index.html', 'CREDITS.txt'])
    sums = {}
    target = OUT / 'byeclaude-press.zip'
    staging = OUT / 'byeclaude-press.tmp.zip'
    with ZipFile(staging, 'w', compression=ZIP_STORED) as z:
        for name in sorted(paths):
            file = OUT / name
            assert file.is_file() and file.resolve() == OUT.resolve() / name
            data = file.read_bytes()
            sums[name] = sha(data)
            if name in videos:
                assert sums[name] == videos[name], 'Re-run check.py on modified renders.'
            z.writestr(ZipInfo(name), data)
        manifest = ''.join(f'{digest}  {file}\n' for file, digest in sums.items()).encode('utf-8')
        z.writestr(ZipInfo('SHA256SUMS.txt'), manifest)
    with ZipFile(staging) as z:
        assert z.testzip() is None and len(z.namelist()) == len(paths) + 1
        assert set(z.namelist()) == set(paths) | {'SHA256SUMS.txt'}
        assert all(sha(z.read(name)) == digest for name, digest in sums.items())
    staging.replace(target)
    (OUT / 'SHA256SUMS.txt').write_bytes(manifest)
    with target.open('rb') as f:
        digest = hashlib.file_digest(f, 'sha256').hexdigest()
    (OUT / 'byeclaude-press.zip.sha256').write_text(f'{digest}  {target.name}\n', encoding='ascii')
    print(target.name, target.stat().st_size, 'bytes,', len(paths)+1, 'entries, SHA-256', digest)


if __name__ == '__main__':
    bundle()
