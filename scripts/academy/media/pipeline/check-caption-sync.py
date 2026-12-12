"""Checks that every caption appears with the voice, never clearly before it.
Usage: check-caption-sync.py <captions.vtt> <video-or-audio-file> [caption-timing.json]

Two independent measurements are used:
1. The pauses in the finished audio (ffmpeg silencedetect). A caption that follows a pause must begin just as the
   voice resumes.
2. caption-timing.json from the build (in its work folder): for every caption, when its first and last words are
   spoken, as reported by the voice model. This covers captions that begin in the middle of a sentence, where there
   is no pause to measure. Where both measurements exist they are compared with each other.
Exits with status 1 if a caption appears more than 0.10 s before its first spoken word (0.15 s against a pause
measured in the audio, which is less exact), more than 0.25 s after it, or is shown during a pause."""
import json, re, subprocess, sys

EARLY, LATE = 0.15, 0.25          # against pauses measured in the finished audio
WORD_EARLY = 0.10                  # against the first spoken word reported by the voice model

def seconds(stamp):
    h, m, s = stamp.split(':')
    return int(h) * 3600 + int(m) * 60 + float(s)

cues = []
for block in open(sys.argv[1], encoding='utf-8').read().split('\n\n')[1:]:
    lines = [line for line in block.strip().split('\n') if line]
    if not lines:
        continue
    at = next(i for i, line in enumerate(lines) if '-->' in line)
    start, end = [seconds(part.strip()) for part in lines[at].split('-->')]
    cues.append((start, end, ' '.join(lines[at + 1:])))
report = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', sys.argv[2], '-vn', '-af', 'silencedetect=noise=-38dB:d=0.08', '-f', 'null', '-'], capture_output=True, text=True).stderr
marks = re.findall(r'silence_(start|end): ([0-9.]+)', report)
pauses, begin = [], 0.0
for kind, value in marks:
    if kind == 'start':
        begin = float(value)
    else:
        pauses.append((begin, float(value)))
timing = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else None
problems = []
if timing is not None and len(timing) != len(cues):
    problems.append(f'caption-timing.json has {len(timing)} captions but the file has {len(cues)}')
    timing = None

at_pause, inside, words, agree = [], 0, [], []
for index, (start, end, text) in enumerate(cues):
    near = [(a, b) for a, b in pauses if a - 0.05 <= start <= b + 0.05]
    resume = near[0][1] if near else None
    if resume is not None:
        offset = start - resume                 # negative: the caption appears before the voice resumes
        at_pause.append(offset)
        if offset < -EARLY: problems.append(f'cue {index + 1} appears {-offset:.2f} s before the voice: {text[:40]}')
        if offset > LATE: problems.append(f'cue {index + 1} appears {offset:.2f} s after the voice has started: {text[:40]}')
    else:
        inside += 1
    if timing is not None:
        voice = timing[index]['voiceStart']
        offset = start - voice
        words.append(offset)
        if offset < -WORD_EARLY: problems.append(f'cue {index + 1} appears {-offset:.2f} s before its first word: {text[:40]}')
        if offset > LATE: problems.append(f'cue {index + 1} appears {offset:.2f} s after its first word: {text[:40]}')
        if end < timing[index]['voiceEnd'] - 0.25: problems.append(f'cue {index + 1} disappears {timing[index]["voiceEnd"] - end:.2f} s before its last word ends: {text[:40]}')
        if resume is not None: agree.append(voice - resume)
    elif resume is None:
        problems.append(f'cue {index + 1} begins inside a sentence and there is no caption-timing.json to check it against: {text[:40]}')
    silent = [(a, b) for a, b in pauses if a <= end - 0.6 and b >= end and a <= start]
    if silent:
        problems.append(f'cue {index + 1} is shown entirely during a pause: {text[:40]}')

def spread(values):
    values = sorted(values)
    return f'median {values[len(values) // 2]:+.2f} s, earliest {values[0]:+.2f} s, latest {values[-1]:+.2f} s'

print(f'{len(cues)} cues; {len(at_pause)} begin at a pause in the voice, {inside} begin inside a sentence')
if at_pause: print('cue start against the voice resuming (measured in the audio): ' + spread(at_pause))
if words: print('cue start against its first spoken word (from the voice model):  ' + spread(words))
if agree: print('first spoken word against the measured pause (the two methods):   ' + spread(agree))
print('\n'.join(problems) if problems else 'no problems found')
sys.exit(1 if problems else 0)
