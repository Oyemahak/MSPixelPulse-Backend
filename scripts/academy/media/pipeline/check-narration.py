"""Compares what a speech-to-text model heard with the words that were meant to be spoken.
Usage: check-narration.py <tts-jobs.json> <transcript.txt>
Prints the word accuracy and every place where the two differ. This is an objective check, not a listening test."""
import difflib, json, re, sys

NUMBERS = {'0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine', '10': 'ten', '15': 'fifteen', '18': 'eighteen'}
SAME = {'wifi': 'wi fi', 'ok': 'okay', 'e mail': 'email', 'macbook': 'mac book', 'airdrop': 'air drop', 'icloud': 'i cloud', 'iphone': 'i phone', 'macos': 'mac o s', 'mac os': 'mac o s', '@': ' at ', '.com': ' dot com'}

def words(text):
    text = text.lower().replace('’', "'").replace('-', ' ').replace('—', ' ')
    for a, b in SAME.items():
        text = text.replace(a, b)
    text = re.sub(r"[^a-z0-9' ]+", ' ', text)
    return [NUMBERS.get(word, word).strip("'") for word in text.split() if word.strip("'")]

meant = words(' '.join(job['text'] for job in json.load(open(sys.argv[1]))))
heard = words(open(sys.argv[2]).read())
matcher = difflib.SequenceMatcher(None, meant, heard, autojunk=False)
wrong = 0
for tag, a1, a2, b1, b2 in matcher.get_opcodes():
    if tag == 'equal':
        continue
    wrong += max(a2 - a1, b2 - b1)
    print(f"{tag:8} meant: {' '.join(meant[max(0, a1 - 3):a2 + 3])!r}  heard: {' '.join(heard[max(0, b1 - 3):b2 + 3])!r}")
print(f"words meant {len(meant)}, heard {len(heard)}, differences {wrong}, accuracy {100 * (1 - wrong / len(meant)):.1f}%")
