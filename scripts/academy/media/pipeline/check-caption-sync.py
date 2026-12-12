"""Checks that caption cues begin when the voice begins, by measuring the pauses in the finished audio.
Usage: check-caption-sync.py <captions.vtt> <video-or-audio-file>
A cue that follows a pause should begin just before the voice resumes. A cue that begins in the middle of a
sentence has no pause to line up with; its start is an estimate, and those cues are counted separately."""
import re, subprocess, sys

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
at_pause, inside, problems = [], 0, []
for index, (start, end, text) in enumerate(cues):
    near = [(a, b) for a, b in pauses if a - 0.05 <= start <= b + 0.05]
    if near:
        offset = start - near[0][1]          # negative: the cue appears before the voice resumes
        at_pause.append(offset)
        if offset < -0.5:
            problems.append(f'cue {index + 1} appears {-offset:.2f} s before the voice: {text[:40]}')
    else:
        inside += 1
    silent = [(a, b) for a, b in pauses if a <= end - 0.6 and b >= end and a <= start]
    if silent:
        problems.append(f'cue {index + 1} is shown entirely during a pause: {text[:40]}')
at_pause.sort()
print(f'{len(cues)} cues; {len(at_pause)} begin at a pause in the voice, {inside} begin inside a sentence (estimated)')
if at_pause:
    print(f'cue start relative to the voice resuming: median {at_pause[len(at_pause) // 2]:+.2f} s, earliest {at_pause[0]:+.2f} s, latest {at_pause[-1]:+.2f} s')
print('\n'.join(problems) if problems else 'no problems found')
