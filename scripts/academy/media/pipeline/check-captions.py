"""Checks a WebVTT caption file: cue order, overlaps, time on screen, lines per cue, line width and awkward breaks.
Usage: check-captions.py <captions.vtt> [video-seconds]
Exits with status 1 when a problem is found, so a build script can stop."""
import re, sys

LINE = 42
DANGLING = {'a', 'an', 'the', 'of', 'to', 'and', 'or', 'your', 'my', 'our', 'for', 'with', 'from', 'into', 'by', 'is', 'are', 'its'}
# The first line of a two-line caption must not stop on these either (the same list the builder avoids).
LINE_DANGLING = DANGLING | {'in', 'on', 'at', 'we', 'you', 'i', 'they', 'such', 'than', 'that', 'this', 'these', 'those', 'be', 'can', 'will', 'as', 'when', 'if', 'but', 'then', 'so'}

def seconds(stamp):
    h, m, s = stamp.split(':')
    return int(h) * 3600 + int(m) * 60 + float(s)

def bare(word):
    return re.sub(r"[^a-z0-9’']", '', word.lower())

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
    whole = ' '.join(lines)
    words = whole.split()
    if end <= start: problems.append(f'cue {i + 1}: ends before it starts')
    if i and start < cues[i - 1][1]: problems.append(f'cue {i + 1}: overlaps the one before')
    if len(lines) > 2: problems.append(f'cue {i + 1}: {len(lines)} lines')
    if end - start < 1: problems.append(f'cue {i + 1}: only {end - start:.2f} s on screen: {whole[:40]}')
    if end - start > 6.5: problems.append(f'cue {i + 1}: {end - start:.2f} s long')
    for line in lines:
        if len(line) > LINE: problems.append(f'cue {i + 1}: line of {len(line)} characters: {line}')
    # Awkward breaks: a caption of one or two stray words, or a caption or line that stops on a word that
    # belongs with what follows.
    sentence = bool(re.search(r'[.!?]["”’)]*$', whole))
    if len(words) < 2 and not sentence: problems.append(f'cue {i + 1}: a single word on its own: {whole}')
    if len(words) < 3 and not sentence and not re.search(r'[,;:—]$', whole): problems.append(f'cue {i + 1}: only {len(words)} words, not a whole phrase: {whole}')
    for n, line in enumerate(lines):
        last = line.split()[-1]
        stops = LINE_DANGLING if n < len(lines) - 1 else DANGLING
        if bare(last) in stops and bare(last) == last.lower():
            problems.append(f'cue {i + 1}: {"line" if n < len(lines) - 1 else "caption"} ends on "{last}": {line}')
    if len(lines) == 2 and min(len(line) for line in lines) < 6 and len(whole) > LINE:
        problems.append(f'cue {i + 1}: a very short line: {" / ".join(lines)}')
length = [end - start for start, end, _ in cues]
width = [len(line) for _, _, lines in cues for line in lines]
rate = [sum(len(line) for line in lines) / (end - start) for start, end, lines in cues]
print(f'{len(cues)} cues, first {cues[0][0]:.2f} s, last ends {cues[-1][1]:.2f} s')
print(f'time on screen {min(length):.2f}–{max(length):.2f} s (mean {sum(length) / len(length):.2f}); longest line {max(width)} characters; '
      f'one-line cues {sum(len(lines) == 1 for _, _, lines in cues)}, two-line cues {sum(len(lines) == 2 for _, _, lines in cues)}; reading speed up to {max(rate):.1f} characters a second')
if len(sys.argv) > 2 and cues[-1][1] > float(sys.argv[2]): problems.append('last cue ends after the video')
print('\n'.join(problems) if problems else 'no problems found')
sys.exit(1 if problems else 0)
