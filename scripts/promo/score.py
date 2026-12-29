"""Render the original 30-second promo score and foley. No samples or audio inputs.

Run with Python 3, NumPy, SciPy and ffmpeg on PATH. All editorial cues are
integer frames in cues.json. Musical time is independent of video quantization.
"""

import json
import math
import re
import subprocess
import wave
from pathlib import Path

import numpy as np
from numpy.linalg import norm
from scipy import signal


HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "output" / "promo" / "audio"
CUE = json.loads(HERE.joinpath("cues.json").read_text(encoding="utf-8"))
SR = 48_000
FPS = CUE["fps"]
assert SR % FPS == 0
SPF = SR // FPS
N = CUE["frames"] * SPF
DROP = CUE["drop"] / FPS
BEAT = 60 / CUE["bpm"]
TAU = 2 * math.pi
RNG = np.random.default_rng(20971)
EVENTS = []


def bus():
    return np.zeros((N, 2), dtype=np.float32)


drums, bass, guitars, texture, foley, typing, pulse = (bus() for _ in range(7))
duck = np.ones(N)
space = np.ones(N)


def timeline(seconds):
    return np.arange(round(seconds * SR)) / SR


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def sine(frequency, t):
    return np.sin(TAU * frequency * t)


def phase(frequencies):
    return np.cumsum(frequencies) * (TAU / SR)


def env(t, attack=0.001, decay=0.055, release=0.008):
    tail = np.minimum((t[-1] - t) / release, 1)
    return (1 - np.exp(-t / attack)) * np.exp(-t / decay) * tail


def filter_audio(x, band, kind="bandpass", order=2):
    sos = signal.butter(order, band, btype=kind, fs=SR, output="sos")
    return signal.sosfilt(sos, x, axis=0)


def noise(t, low, high):
    x = filter_audio(RNG.standard_normal(len(t)), (low, high))
    return x / np.std(x)


def put(dest, sec, sound, level=1, pan=0):
    start = round(sec * SR)
    stop = min(start + len(sound), N)
    assert 0 <= start < stop
    segment = dest[start:stop]
    mono = sound[:stop - start] * level
    segment[:, 0] += mono * math.sqrt(1 - pan)
    segment[:, 1] += mono * math.sqrt(1 + pan)


def mark(name, frame, **details):
    EVENTS.append(dict(name=name, frame=frame, sample=frame * SPF, **details))
    return frame / FPS


def dip(curve, sec, depth, hold, recovery, pre=0.004):
    """Anticipate a transient briefly, then release smoothly."""
    start = max(0, round((sec - pre) * SR))
    end = min(round((sec + hold + recovery) * SR), N)
    t = np.arange(start, end) / SR - sec
    ramp = np.clip(np.maximum(-t / pre, (t - hold) / recovery), 0, 1)
    curve[start:end] = np.minimum(curve[start:end], 1 - depth * np.cos(ramp * np.pi / 2) ** 2)


def step(bar, sixteenth=0):
    # Keep the grid straight. Where a downstroke doubles a picture impact,
    # use the picture time for all its layers, including the low end.
    return DROP + BEAT * (bar * 4 + sixteenth / 4)


def kick(sec, strength=1):
    t = timeline(.375)
    p = phase(49 + 84 * np.exp(-t / .023) + 179 * np.exp(-t / .0033))
    skin = np.sin(p) + .24 * np.sin(p * 2 + .13) + .12 * np.sin(p * 3.07)
    shell = np.sin(p * 1.63) * env(t, .0004, .038)
    drum = np.tanh(1.9 * skin) * env(t, .00046, .114, .042) + .38 * shell
    beater = noise(t, 1070, 4800) * env(t, .00014, .005)
    put(drums, sec, drum + .43 * beater, .79 * strength)
    dip(duck, sec, min(.82, .75 * strength), .032, .111)


def snare(sec, strength=1, pan=0):
    t = timeline(.34)
    p = phase(RNG.uniform(.98, 1.02) * (168 + 79 * np.exp(-t / .0092)))
    skin = np.sin(p) + .59 * np.sin(1.61 * p) + .26 * np.sin(2.72 * p)
    drum = skin * env(t, .0004, .064)
    wires = noise(t, 1340, 10900) * env(t, .0014, .070)
    crack = noise(t, 610, 4150) * env(t, .00014, .014)
    put(drums, sec, np.tanh(1.56 * drum + .83 * wires + .95 * crack), .68 * strength, pan)
    # A second, much shorter attack made by the stick striking the rim.
    rim = resonance(t, [(389, .037, .52), (866, .021, .41), (2162, .016, .36)])
    for side in (-1, 1):
        rattle = noise(t, 820, 6200) * env(t, .0005, .038)
        put(drums, sec + RNG.uniform(.007, .016), rim + rattle, .19 * strength, side * .52)


def chain(sec, strength, open_link=False):
    """Steel links settling against a rail, in place of a metronomic hat."""
    t = timeline(.275 if open_link else .103)
    decay = .065 if open_link else RNG.uniform(.013, .024)
    pitch = RNG.uniform(.927, 1.076)
    modes = [(2492, .67, .32), (3893, 1, .36), (5191, .91, .42),
             (6242, .72, .29), (8485, .56, .33)]
    ring = resonance(t, [(k * pitch, decay * d, a) for k, d, a in modes])
    rasp = noise(t, 5130, 13700) * env(t, .00034, decay, .017)
    put(drums, sec, .67 * ring + rasp, strength * .136, -.31 if open_link else .32)
    if open_link:
        put(drums, sec + .017, noise(t, 2400, 8400) * env(t, .0003, .044),
            .075 * strength, .42)


def floor_drum(sec, pitch, strength, pan):
    t = timeline(.265)
    p = phase(pitch * (1 + .46 * np.exp(-t / .020)))
    drum = np.sin(p) + .54 * np.sin(1.61 * p) + .27 * np.sin(2.2 * p)
    hit = noise(t, 635, 3850) * env(t, .00018, .009)
    put(drums, sec, np.tanh(1.26 * drum) * env(t, .00045, .077) + .45 * hit,
        .475 * strength, pan)


def rhythm():
    # The first two hits leave a wide half-time space. In the middle, shift
    # to a broken backbeat, then cut the kit entirely for the receipt.
    patterns = [
        # Kick, snare, ghost strokes, steel accents. Picture hits are below.
        ([4, 5, 6, 10], [8], [7], [2, 6, 10]),
        ([0, 1, 3, 6, 13], [4, 12], [7, 15], [0, 6, 11, 14]),
        ([0, 3], [4], [2, 7, 11], [0, 6, 10]),
        ([], [12], [6, 11], [2, 6, 10, 14]),
        ([6, 7, 11, 14], [8], [5, 13], [0, 6, 10, 15]),
        ([0, 3, 6, 10, 11, 14], [4, 12], [7, 9, 15], [0, 6, 10, 14]),
        ([0, 2, 5, 7, 10], [4, 12], [3, 9], [0, 5, 8, 11]),
        ([3, 6, 11, 14], [8], [7, 13], [2, 5, 10, 14]),
        ([0, 3, 7, 10, 13], [4, 12], [2, 6, 9, 14], [0, 6, 10, 13]),
        ([0], [], [], []),
        ([4, 5, 6, 10, 12, 14], [8], [7, 11], [2, 6, 10, 14]),
        ([0, 6, 9, 10, 14], [8, 12], [5, 11], [0, 6, 10, 13]),
        ([0, 1, 3, 6, 8], [3, 8], [], [0, 6]),
    ]
    for bar, (kicks, backbeats, ghosts, steel) in enumerate(patterns):
        for i in kicks:
            kick(step(bar, i), .77 if i - 1 in kicks else .96)
        for i in backbeats:
            snare(step(bar, i) + .003, 1.05 if i == 8 else .92)
        for i in ghosts:
            snare(step(bar, i) + RNG.uniform(-.005, .009), RNG.uniform(.17, .29), .17)
        for i in steel:
            chain(step(bar, i) + .002, RNG.uniform(.75, 1), i in (6, 14))
        if bar in (1, 5, 6, 8, 11):
            for i in (2, 4, 7, 9, 12):
                if i not in steel:
                    chain(step(bar, i) + RNG.uniform(-.004, .005), .48)
    fills: list[tuple[int, list[float]]] = [(3, [13, 14, 15]), (6, [13, 14, 14.5]), (8, [14, 15])]
    for bar, positions in fills:
        for i, offset in enumerate(positions):
            floor_drum(step(bar, offset), [155, 120, 92][i], .86, .42 - .42 * i)
    for frame in [*CUE["cuts"][1:6], CUE["destinations"], CUE["stamp"], CUE["cuts"][-1]]:
        kick(frame / FPS, 1.05)
    for frame in CUE["stickers"]:
        kick(frame / FPS, .80)


def bass_string(sec, note, duration, gain, bend):
    t = timeline(duration)
    pitch = note + .53 * np.exp(-t / .012) + bend * np.maximum(0, t / duration * 3 - 2) ** 2
    p = phase(hz(pitch))
    fundamental = np.sin(p)
    picked = fundamental + .68 * np.sin(2 * p + .13) + .36 * np.sin(3.004 * p)
    picked += .28 * np.sin(5.01 * p - .09) + .13 * np.sin(9.016 * p) * np.exp(-t / .128)
    picked += .29 * noise(t, 730, 3450) * env(t, .0002, .011)
    grit = filter_audio(np.tanh(2.8 * picked), (99, 2150))
    amp = env(t, .0015, 1.12, min(.042, duration * .31))
    put(bass, sec, (.355 * fundamental + .385 * grit) * amp, gain)


def string_pick(p, t, muted):
    """A pick excites fewer high modes near the neck than at the bridge."""
    pick, pickup = RNG.uniform(.10, .19), RNG.uniform(.072, .107)
    string = np.zeros_like(t)
    for k in range(1, 27):
        weight = math.sin(math.pi * k * pick) * math.sin(math.pi * k * pickup) / k ** 1.42
        stretch = k * math.sqrt(1 + .000045 * k * k)
        losses = (3.9 if muted else .87) + k * (.98 if muted else .37)
        string += weight * np.sin(stretch * p + RNG.uniform(-.12, .12)) * np.exp(-losses * t)
    return string


def guitar(sec, note, duration, gain, bend, muted):
    """Two separate takes through a driven preamp and band-limited speaker."""
    t = timeline(duration)
    for side in (-1, 1):
        pitch = note + 12 + side * .036 + RNG.uniform(-.025, .025)
        pitch += (.68 if muted else .31) * np.exp(-t / .022)
        pitch += bend * np.maximum(0, t / duration * 3 - 2) ** 2
        voice = string_pick(phase(hz(pitch)), t, muted)
        if not muted:
            lag = round(SR * RNG.uniform(.002, .006))
            fifth = string_pick(phase(hz(pitch[lag:] + 7.02)), t[:-lag], False)
            voice[lag:] += .70 * fifth
        scrape = noise(t, 1240, 6150) * env(t, .00013, .007)
        buzz = noise(t, 210, 3270) * np.maximum(0, sine(hz(note + 12), t)) ** 2
        voice += .079 * scrape + .038 * buzz
        # Oversample the nonlinear stages. A little low-mid cut and the
        # steep cabinet rolloff keep the distortion dense without fizz.
        hot = signal.resample_poly(voice, 2, 1)
        hot = np.tanh(6.7 * hot + .076) - math.tanh(.076)
        hot = signal.resample_poly(np.tanh(2.35 * hot), 1, 2)
        cab = filter_audio(hot, 103, "highpass")
        cab -= .25 * filter_audio(cab, (294, 690), order=1)
        cab += .34 * filter_audio(cab, (870, 2300), order=1)
        cab = filter_audio(cab, 3820 + side * 275, "lowpass", order=4)
        shape = env(t, .0012, .166 if muted else 1.36, min(.041, duration * .34))
        start = sec + (.0015 if side < 0 else .010) + RNG.uniform(-.001, .001)
        put(guitars, start, cab * shape, gain * .478, side * .956)


def tension(sec, stop, level):
    """Uneven bowed steel under the gaps. Keep the pitch cluster unresolved."""
    t = timeline(stop - sec)
    for side in (-1, 1):
        rubbing = noise(t, 185, 3620)
        metal = np.zeros_like(t)
        for freq, width, weight in ((166, 23, .74), (231, 21, .58), (351, 13, .6),
                                    (498, 38, .37), (908, 26, .24), (1863, 76, .13)):
            mode = filter_audio(rubbing, (freq - width, freq + width))
            metal += weight * mode / np.std(mode)
        pressure = np.maximum(0, np.sin(np.pi * t / t[-1])) ** .69
        shudder = .83 + .11 * sine(8.3 + .16 * side, t) + .06 * sine(19.6, t)
        abrasion = np.tanh(metal * shudder + .28 * rubbing)
        put(texture, sec, abrasion * pressure * shudder, level, side * .77)


def grind(sec, stop, level):
    """A low E under load, beating against an unstable fifth and a flat ninth."""
    t = timeline(stop - sec)
    beat = (t + sec - DROP) / BEAT
    pressure = .72 + .28 * np.exp(-4.2 * np.mod(beat, 1))
    pressure *= np.minimum(1, t / .085) * np.minimum(1, (t[-1] - t) / .132)
    for side in (-1, 1):
        drift = .046 * sine(.45, t) + .061 * sine(1.72 + side * .10, t)
        p = phase(hz(28 + side * .031 + drift))
        rotor = np.sin(p) + .71 * np.sin(2.005 * p) + .43 * np.sin(3.014 * p)
        howl = np.sin(1.484 * p + .39 * np.sin(4.12 * p))
        howl += .76 * np.sin(2.117 * p) + .37 * np.sin(6.01 * p)
        scuff = .39 * noise(t, 145, 770) + .27 * noise(t, 811, 3800)
        drive = rotor + .72 * howl + scuff * (.77 + .43 * np.sin(2.01 * p))
        # The pedal stays on E as the upper part moves. The distortion
        # produces difference tones between the two strings and the motor.
        speaker = np.tanh(2.9 * drive) + .37 * np.tanh(1.7 * scuff)
        body = filter_audio(speaker, (94, 2240), order=3)
        body += .39 * filter_audio(body, (253, 786), order=1)
        put(texture, sec, body * pressure, level, .79 * side)


def band():
    # E pedal. Strike, two choked repeats, then the tritone. F grinds
    # back down a semitone against E. The last note dives out of tune.
    # Each stroke is (sixteenth, fret, length, optional end bend in semitones).
    head: list[tuple[float, ...]] = [(4, 0, .74), (5, 0, .72), (6, 6, 1.53), (8, 0, 2.74)]
    parts: list[list[tuple[float, ...]]] = [
        head,
        [(0, 0, .69), (1, 0, .81), (3, 1, 2.18, -1), (6, 0, .86), (7, 0, .66)],
        [(0, 0, 1.36), (3, 0, .76), (4, 6, 1.42, -2)],
        [(12, 1, 2.25, -1)],
        [(6, 0, .82), (7, 0, .86), (8, 6, 2.96), (11, 1, 2.43, -1), (14, 0, 1.76)],
        [(0, 0, 2.74), (3, 0, .82), (4, 0, .76), (6, 1, 3.59, -1),
         (10, 0, .81), (11, 0, .79), (12, 6, 1.87), (14, 5, 1.85)],
        [(0, 0, 1.91), (2, 0, .84), (5, 0, .86), (7, 1, 2.93), (10, 0, 3.93, -2.5)],
        [(3, 0, 2.58), (6, 0, 1.77), (8, 6, 2.81), (11, 0, 1.35), (14, 1, 1.83, -1)],
        [(0, 0, 2.73), (3, 0, .82), (4, 0, .86), (7, 6, 2.73),
         (10, 1, 2.80, -1), (13, 0, 2.34, -2)],
        [(0, 0, 1.44, -6)],
        [*head, (12, 1, 1.53), (14, 0, .77)],
        [(0, 0, 1.52), (6, 0, .75), (8, 6, 1.8), (10, 5, 1.64), (12, 1, 2.87, -1)],
        [(0, 0, .75), (1, 0, .75), (3, 6, 1.81), (6, 1, 1.62), (8, 0, 3.2, -3.5)],
    ]

    def strike(sec, fret, length, bend=0, level=1, amp=1):
        muted = length < 1.5
        duration = length * BEAT / 4
        bass_string(sec, 28 + fret, duration, level, bend)
        if amp:
            guitar(sec, 28 + fret, duration, level * amp, bend, muted)

    for bar, part in enumerate(parts):
        for i, fret, length, *slide in part:
            exposed = bar in (2, 7, 8)
            amp = 0 if bar == 2 and i == 0 else .78 if exposed else 1
            strike(step(bar, i), fret, length, slide[0] if slide else 0, level=.94 if exposed else 1, amp=amp)
    # Make the edits the rhythmic accents, without rounding to sixteenths.
    for frame, fret, length, bend, amp in [
        (CUE["drop"], 0, 3.59, 0, 1.15), (CUE["cuts"][2], 1, 2.82, -1, 1.03),
        (CUE["cuts"][3], 0, 3.42, 0, .59), (CUE["destinations"], 0, 2.95, 0, .78),
        (CUE["cuts"][4], 0, 3.16, 0, 1), (CUE["cuts"][5], 0, 2.31, 0, .83),
        (CUE["stamp"], 0, 3.59, 0, 1.13), (CUE["cuts"][-1], 0, 2.54, 0, 1.16),
    ]:
        strike(frame / FPS, fret, length, bend, amp=amp)
    for frame, fret in zip(CUE["stickers"], (0, 0, 1, 0)):
        strike(frame / FPS, fret, 1.21, amp=.68)
    for start, end, level in [(4.58, 6, .079), (7.61, 9.21, .064), (9.41, 11.20, .074),
                              (11.28, 12.43, .079), (14.28, 17.78, .061), (18.08, 19.84, .058),
                              (20.26, 21.88, .080), (22.36, 23.61, .064), (24.19, 25.92, .069),
                              (26.08, 28.87, .065)]:
        tension(start, end, level)
    for start, end, level in [(4.50, 5.93, .144), (6.02, 7.36, .138),
                              (12.5, 17.93, .207), (18, 21.95, .219),
                              (23.7, 25.89, .145), (26, 28.86, .161)]:
        grind(start, end, level)


def resonance(t, modes):
    """Damped resonances of a solid object: frequency, decay time, amplitude."""
    return sum(amp * sine(freq, t) * env(t, 0.00014, decay) for freq, decay, amp in modes)


def heart(sec, level):
    for delay, pitch, strength in ((0, 54, 1), (0.208, 73, 0.68)):
        t = timeline(0.327)
        p = phase(pitch + 45 * np.exp(-t / 0.031))
        body = np.sin(p) + 0.40 * np.sin(2 * p) + 0.18 * np.sin(3 * p)
        puff = noise(t, 58, 249) * env(t, 0.009, 0.031)
        beat = body * env(t, 0.004, 0.078, 0.024) + 0.49 * puff
        put(pulse, sec + delay, beat, level * strength)


def intro():
    # 29.10 -> 00.20 has exactly the same 1.10 s interval as subsequent beats.
    for f, level in ((6, 0.30), (39, 0.32), (72, 0.34), (105, 0.36), (873, 0.30)):
        heart(mark("heartbeat", f), level)
    for i, frame in enumerate(CUE["warnings"]):
        sec = mark("alert", frame)
        t = timeline(0.383)
        p = phase((87 - 6 * i) + 126 * np.exp(-t / 0.025))
        impact = np.tanh(1.6 * np.sin(p) + 0.68 * np.sin(2 * p)) * env(t, 0.0011, 0.102)
        shell = resonance(t, [(258 - i * 13, 0.055, .50), (392 - i * 11, 0.045, .22),
                              (741, .023, .32), (1480, .008, .16)])
        smack = noise(t, 390, 3500) * env(t, 0.00025, 0.026)
        put(pulse, sec, impact + 0.75 * shell + 0.47 * smack, 0.53 + 0.054 * i)
        adhesive = noise(t, 1230, 6800) * env(t, .002, .040)
        put(pulse, sec + .004, adhesive, .16, (-1) ** i * .31)
        put(pulse, sec + .031, shell, .27, (-1) ** i * -.21)


def impact(sec, level, pan=0):
    """Contact, deformation and delayed shrapnel from a steel panel."""
    t = timeline(.55)
    p = phase(72 + 118 * np.exp(-t / .019))
    thud = np.tanh(1.58 * np.sin(p) + .39 * np.sin(2 * p)) * env(t, .00065, .108)
    crack = noise(t, 420, 4900) * env(t, .00014, .021)
    put(foley, sec, thud + .68 * crack, level * .80, pan)
    for side in (-1, 1):
        detune = RNG.uniform(.92, 1.06)
        modes = [(179, .097, .68), (295, .166, .50), (437, .11, .39), (696, .107, .33),
                 (1009, .065, .32), (1783, .077, .24), (3112, .040, .23)]
        sheet = resonance(t, [(f * detune, d, a) for f, d, a in modes])
        rattle = noise(t, 390, 6640) * env(t, .004, .094)
        put(foley, sec + (.001 if side < 0 else .005), np.tanh(sheet + .61 * rattle),
            .49 * level, side * .71)
        for lag in (.029, .068, .132, .205):
            shard = timeline(.125)
            pitch = RNG.uniform(630, 1450)
            clank = resonance(shard, [(pitch, .024, .54), (pitch * 2.32, .016, .44)])
            clank += noise(shard, 1580, 10420) * env(shard, .0004, .009)
            put(foley, sec + lag * RNG.uniform(.85, 1.15), clank,
                level * .285 * np.exp(-lag / .121), side * .81)


def tear(sec, side, level, duration):
    """Irregular fibre snaps moving across the stereo field."""
    t = timeline(duration)
    air = noise(t, 240, 2300) * env(t, .004, .089, .051)
    fibre = noise(t, 2700, 12700) * env(t, .001, .064, .036)
    v = .47 * air + .37 * fibre
    position = np.tanh((t - .036) * 22)
    put(foley, sec, v * (1 - position), .5 * level, -side * .89)
    put(foley, sec, v * (1 + position), .5 * level, side * .89)
    for s in np.cumsum(RNG.uniform(.001, .009, 36)):
        if s >= duration:
            break
        grain = timeline(.012)
        snap = noise(grain, 1000, 6800) * env(grain, .0001, .0022)
        put(foley, sec + s, snap, level * .51 * (1 - s / duration), side * (s / duration - .5))


def edit_hits():
    mark("cut", CUE["cuts"][0])
    sec = mark("cut", CUE["drop"], detail="fist, buckling steel, ripped seals and downbeat")
    impact(sec, .96)
    tear(sec, 1, .68, .243)
    tear(sec + .062, -1, .57, .281)
    for j, frame in enumerate(CUE["cuts"][2:]):
        sec = mark("cut", frame)
        direction = (-1) ** j
        # Draw air in, then arrest it with the hit on the actual edit.
        t = timeline(.116)
        whoosh = noise(t, 360, 3480) * env(t, .002, .029, .026)
        put(foley, sec - len(t) / SR, whoosh[::-1], .104, -direction * .42)
        if j == 4:  # Leave room for the printer's roller on its first frame.
            floor_drum(sec, 105, .76, -.17)
            tear(sec, -1, .41, .163)
        else:
            impact(sec, (.73, .48, .61, .58, 0, .79)[j], direction * .11)
        dip(space, sec, .78, .001, .021, pre=.073)


def type_key(sec, char, level):
    row = next(row for row in ("qwertyuiop-", "asdfghjkl", "zxcvbnm", " ") if char in row)
    pan = (row.index(char) - (len(row) - 1) / 2) * .065
    detune = RNG.uniform(.91, 1.08) * (0.69 if char == " " else 1)
    t = timeline(.067)
    switches = [(535, .011, .27), (1062, .0093, .39), (1942, .0051, .44),
                (3419, .0044, .37), (5690, .0032, .19)]
    clack = resonance(t, [(f * detune, d, a) for f, d, a in switches])
    clack += noise(t, 2330, 9600) * env(t, .0001, .0032) * .92
    put(typing, sec, clack, level, pan)
    thock = resonance(t, [(284 * detune, .018, .76), (714 * detune, .011, .51)])
    thock += .46 * noise(t, 602, 2400) * env(t, .00011, .0098)
    put(typing, sec + RNG.uniform(.0020, .0045), thock, level * .63, pan)
    release = noise(t, 2630, 7800) * env(t, .0001, .0033) + .51 * clack
    put(typing, sec + RNG.uniform(.026, .041), release, level * .30, pan)
    dip(space, sec, 0.12, .005, .019)


def keyboard():
    for command in CUE["commands"]:
        key = command["key"]
        for i, char in enumerate(command["text"]):
            frame = command["start"] + command["step"] * i
            sec = mark("key", frame, command=key, index=i, char=char)
            accent = 1.38 if i == len(command["text"]) - 1 else 1.16 if char == " " else 1
            type_key(sec, char, RNG.uniform(.204, .273) * accent)
        sec = mark("enter", command["enter"], command=key)
        t = timeline(.246)
        switch = resonance(t, [(186, .053, .81), (335, .043, .62), (630, .019, .42),
                               (1144, .014, .38), (2178, .008, .37)])
        switch += .77 * noise(t, 850, 6800) * env(t, .00013, .011)
        put(typing, sec, switch, .39, .145)
        put(typing, sec + .010, noise(t, 560, 2500) * env(t, .00014, .021), .265)
        bounce = resonance(t, [(375, .028, .62), (981, .018, .48), (1941, .015, .27)])
        put(typing, sec + .054, bounce, .25, .15)
        dip(space, sec, .40, .026, .097)


def stickers():
    for j, frame in enumerate(CUE["stickers"]):
        sec = mark("sticker", frame)
        pan = (-.36, .24, -.21, .39)[j]
        t = timeline(.205)
        # Short, blunt downward strikes. No pitched confirmation tones.
        shell = resonance(t, [(149 - j * 9, .067, .85), (273, .051, .63), (456, .039, .46)])
        slap = noise(t, 460, 4230) * env(t, .00018, .019)
        fizz = noise(t, 3200, 9400) * env(t, .00027, .021)
        put(foley, sec - .054, fizz[:round(.054 * SR)][::-1], .101, -pan)
        put(foley, sec, np.tanh(shell + .91 * slap), .77, pan)
        put(foley, sec + .014, fizz, .168, pan * .43)
        tear(sec + .026, (-1) ** j, .27, .143)
        dip(space, sec, .53, .003, .019, pre=.045)
    sec = mark("destinations", CUE["destinations"])
    impact(sec, .65)
    dip(space, sec, .57, .002, .025, pre=.065)


def printer():
    sec = mark("paper feed", CUE["cuts"][-2], duration_samples=round(.65 * SR))
    t = timeline(.65)
    # A drawer motor winds up, runs in three gears, then brakes sharply.
    rpm = np.interp(t, [0, .068, .204, .224, .428, .444, .594, .65],
                    [42, 128, 119, 96, 148, 112, 128, 27])
    p = phase(rpm)
    teeth = np.maximum(np.sin(p * .48), 0) ** 6
    motor = np.sin(p) + .50 * np.sin(2 * p) + .34 * np.sin(5 * p) + .15 * np.sin(13 * p)
    paper = noise(t, 770, 5710) * (.24 + .36 * teeth)
    roller = noise(t, 175, 1090) * (.40 + .76 * teeth)
    feed = (.43 * motor + .47 * roller + paper) * env(t, .007, 2.9, .026)
    put(foley, sec, feed, .295, -.08)
    for i, offset in enumerate((.037, .211, .435, .603)):
        tick = timeline(.044)
        parts = resonance(tick, [(312, .012, .47), (632, .014, .63), (1487, .006, .52)])
        put(foley, sec + offset, parts, .25, .27 * (-1) ** i)

    sec = mark("stamp", CUE["stamp"], second_stage_samples=round(.076 * SR))
    t = timeline(.361)
    wood = resonance(t, [(132, .088, .78), (243, .058, .61), (385, .045, .54),
                         (752, .032, .48), (1287, .015, .26)])
    contact = .67 * noise(t, 610, 5860) * env(t, .00019, .025)
    impact(sec, .70)
    put(foley, sec, np.tanh(wood + contact), .86, -.07)
    release = resonance(t, [(260, .051, .84), (563, .038, .62), (1610, .022, .42)])
    release += .8 * noise(t, 1250, 7200) * env(t, .00011, .025)
    put(foley, sec + .076, release, .41, .125)
    dip(space, sec, .27, .014, .062)


def room(source, seconds, decay, low, high):
    """Decorrelated short reflections. Keep the centre and low end dry."""
    t = timeline(seconds)
    reflections = bus()
    mono = source.mean(axis=1)
    for c in range(2):
        impulse = noise(t, low, high) * env(t, .012, decay, .04)
        impulse[:round(SR * (.008 + c * .005))] = 0
        impulse /= norm(impulse)
        for ms, gain in ((16, .41), (31, -.37), (47, .23), (65, .16)):
            impulse[round(SR * (ms + RNG.uniform(-3, 3)) / 1000)] += gain
        reflections[:, c] = signal.oaconvolve(mono, impulse.astype(np.float32))[:N]
    return reflections


def arrangement():
    rhythm()
    band()
    intro()
    edit_hits()
    keyboard()
    stickers()
    printer()

    bass[:] *= duck[:, None]
    guitars[:] *= .77 + .23 * duck[:, None]
    kit = drums * .94 + room(drums, .33, .070, 380, 6200) * .12
    amps = guitars + room(guitars, .25, .051, 410, 4300) * .084
    music = (bass + kit + amps + texture) * space[:, None]
    # Choke the last chord before the heartbeat comes back around.
    choke = round(28.952 * SR)
    fade_start = round(28.837 * SR)
    music[fade_start:choke] *= np.linspace(1, 0, choke - fade_start)[:, None]
    music[choke:] = 0
    physical = typing * 1.12 + foley + pulse
    physical += room(physical, .226, .043, 340, 6720) * .070
    mix = filter_audio(music + physical, 29, "highpass")
    # Keep the impact centred on a phone or mono speaker.
    mid = mix.mean(axis=1)
    side = filter_audio(mix[:, 0] - mix[:, 1], 137, "highpass") * .5
    mix[:, 0] = mid + side
    mix[:, 1] = mid - side
    return mix


def decibels(x):
    return 20 * np.log10(max(float(x), 1e-10))


def rms(x):
    return np.mean(x ** 2) ** .5


def integrated_loudness(x):
    # K-weighting at 48 kHz. The final PCM is measured independently by ffmpeg.
    y = signal.sosfilt([[1.53512486, -2.69169619, 1.19839281, 1, -1.69065929, .73248077],
                       [1, -2, 1, 1, -1.99004745, .99007225]], x, axis=0)
    energy = (y ** 2).sum(axis=1).reshape(-1, SR // 10).mean(axis=1)
    blocks = np.convolve(energy, np.ones(4) / 4, mode="valid")
    blocks = blocks[blocks > 10 ** ((-70 + .691) / 10)]
    loud = blocks[blocks > blocks.mean() * .1]
    return -.691 + 10 * np.log10(loud.mean())


def master(raw):
    # Saturate only high peaks with a smooth knee. Both channels receive
    # identical gain to preserve the stereo position of each transient.
    gain = 10 ** ((-14.1 - integrated_loudness(raw)) / 20)
    for _ in range(3):
        x = raw * gain
        peak = np.max(np.abs(x), axis=1, keepdims=True)
        mastered = x / (1 + (peak / .717) ** 6) ** (1 / 6)
        gain *= 10 ** ((-14.1 - integrated_loudness(mastered)) / 20)
    assert np.all(np.isfinite(mastered))
    return mastered


def encode(x, path):
    # Triangular dither and little-endian 24-bit PCM. Silent pads stay zero.
    dither = RNG.random(x.shape) - RNG.random(x.shape)
    pcm = np.rint(x * 8388607 + dither * (np.abs(x) > 1e-8)).astype("<i4")
    with wave.Wave_write(str(path)) as output:
        output.setparams((2, 3, SR, N, "NONE", "not compressed"))
        output.writeframes(pcm.view("u1").reshape(-1, 4)[:, :3].tobytes())


def check(path, x):
    with wave.open(str(path), "rb") as recording:
        assert recording.getparams()[:4] == (2, 3, SR, N)
        rendered = recording.readframes(N)
        assert len(rendered) == N * 6
        assert rendered[:6] == rendered[-6:] == bytes(6)
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af",
           "loudnorm=I=-14:TP=-1.5:LRA=9:print_format=json", "-f", "null", "-"]
    meter = subprocess.run(cmd, check=True, capture_output=True, text=True).stderr
    match = re.search(r'\{[^}]*"input_i".*?\}', meter, re.S)
    if not match:
        raise ValueError("ffmpeg did not return a loudness report")
    metrics = json.loads(match.group())
    measured = {k: float(v) for k, v in metrics.items() if k.startswith("input_")}
    report = {
        "file": path.name, "format": "PCM 24-bit little-endian", "sample_rate": SR,
        "channels": 2, "samples_per_channel": N, "duration_seconds": N / SR,
        "fps": FPS, "samples_per_frame": SPF, "bpm": CUE["bpm"],
        "loop_heartbeat_gap_seconds": (N - 873 * SPF + 6 * SPF) / SR,
        "ffmpeg_loudnorm": measured, "peak_dbfs": round(decibels(np.abs(x).max()), 3),
        "rms_dbfs": round(decibels(rms(x)), 3),
        "stereo_correlation": round(float(np.corrcoef(x.T)[0, 1]), 4),
        "side_to_mid_db": round(decibels(rms(x[:, 0] - x[:, 1]) / rms(x.sum(axis=1))), 3),
        "max_abs_dc": round(float(abs(x.mean(axis=0)).max()), 9),
        "silent_loop_endpoints": True,
        "section_rms_dbfs": {
            str(sec): round(decibels(rms(x[round(sec * SR):round(stop * SR)])), 2)
            for sec, stop in zip([0, 4.5, 6, 7.5, 12.5, 18, 22, 23.7, 26, 29.1],
                                 [4.5, 6, 7.5, 12.5, 18, 22, 23.7, 26, 29.1, 30])
        },
        "events": sorted(EVENTS, key=lambda event: event["sample"]),
    }
    for event in EVENTS:
        a = event["sample"]
        if event["name"] == "cut" and a == 0:
            continue
        if event["name"] in ("key", "enter"):
            track = typing
        elif event["name"] in ("alert", "heartbeat"):
            track = pulse
        else:
            track = foley
        peak = np.max(np.abs(track[a:a + round(.025 * SR)]))
        assert peak > .01, event
    assert len([e for e in EVENTS if e["name"] == "key"]) == sum(len(c["text"]) for c in CUE["commands"])
    print(json.dumps({k: v for k, v in report.items() if k != "events"}, indent=2))
    assert measured["input_tp"] <= -2.3 and abs(measured["input_i"] + 14) < .35
    assert report["stereo_correlation"] > 0.40
    return report


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    audio = master(arrangement())
    wav = OUT / "mix.wav"
    encode(audio, wav)
    results = check(wav, audio)
    (OUT / "timing-qa.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
