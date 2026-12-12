"""Checks a WebVTT caption file: cue order, overlaps, cue length in seconds, lines per cue and line width.
Usage: check-captions.py <captions.vtt> [video-seconds]"""
import re, sys

def seconds(stamp):
    h, m, s = stamp.split(':')
    return int(h) * 3600 + int(m) * 60 + float(s)

text = open(sys.argv[1], encoding='utf-8').read()
assert text.startswith('WEBVTT'), 'file does not start with WEBVTT'
cues = []
for block in text.split('\n\n')[1:]:
    lines = [line for line in block.strip().split('\n') if line]
    if not lines:
        continue
    at = next(i for i, line in enumerate(lines) if '-->' in line)
    start, end = [seconds(part.strip()) for part in lines[at].split('-->')]
    cues.append((start, end, lines[at + 1:]))
problems = []
for i, (start, end, lines) in enumerate(cues):
    if end <= start: problems.append(f'cue {i + 1}: ends before it starts')
    if i and start < cues[i - 1][1]: problems.append(f'cue {i + 1}: overlaps the one before')
    if len(lines) > 2: problems.append(f'cue {i + 1}: {len(lines)} lines')
    if end - start < 1: problems.append(f'cue {i + 1}: only {end - start:.2f} s')
    if end - start > 6.5: problems.append(f'cue {i + 1}: {end - start:.2f} s long')
    for line in lines:
        if len(line) > 44: problems.append(f'cue {i + 1}: line of {len(line)} characters')
length = [end - start for start, end, _ in cues]
width = [len(line) for _, _, lines in cues for line in lines]
rate = [sum(len(line) for line in lines) / (end - start) for start, end, lines in cues]
print(f'{len(cues)} cues, first {cues[0][0]:.2f} s, last ends {cues[-1][1]:.2f} s')
print(f'cue length {min(length):.2f}–{max(length):.2f} s (mean {sum(length) / len(length):.2f}); longest line {max(width)} characters; reading speed up to {max(rate):.1f} characters a second')
if len(sys.argv) > 2 and cues[-1][1] > float(sys.argv[2]): problems.append('last cue ends after the video')
print('\n'.join(problems) if problems else 'no problems found')
