"""Local narration with Kokoro-82M. Usage: tts.py <jobs.json> <model-folder> <cache-folder>

jobs.json is a list of {"text", "voice", "speed"}; one 24 kHz mono WAV is written per job, named by the
sha256 of (text, voice, speed, model revision), so repeated runs only generate what changed.
Beside each WAV a "<key>.words.json" file lists every spoken word with the moment it starts and ends in that
WAV, as reported by the voice model itself. The captions are timed from these, so they follow the real voice.
Prints one JSON line per job: {"key", "file", "words", "seconds", "cached"}.
"""
import hashlib, json, os, sys
from pathlib import Path

jobs = json.loads(Path(sys.argv[1]).read_text())
model_dir, cache = Path(sys.argv[2]), Path(sys.argv[3])
cache.mkdir(parents=True, exist_ok=True)
revision = "unknown"
files = model_dir / "FILES.md"
if files.exists():
    for line in files.read_text().splitlines():
        if "Revision" in line:
            revision = line.split("`")[1]

def key(job):
    return hashlib.sha256(json.dumps([job["text"], job["voice"], job["speed"], revision]).encode()).hexdigest()[:24]

def ready(job):
    return (cache / (key(job) + ".wav")).exists() and (cache / (key(job) + ".words.json")).exists()

todo = [job for job in jobs if not ready(job)]
done = set()
pipelines = {}
if todo:
    os.environ.setdefault("HF_HUB_OFFLINE", "1")  # everything needed is in the local model folder
    import numpy as np, soundfile as sf, torch
    from kokoro import KModel, KPipeline
    device = os.environ.get("KOKORO_DEVICE", "cpu")
    model = KModel(repo_id="hexgrad/Kokoro-82M", config=str(model_dir / "config.json"), model=str(model_dir / "kokoro-v1_0.pth")).to(device).eval()
    lead = 0.06  # a short cushion at both ends so words are never clipped at joins
    for job in todo:
        name = key(job)
        if name in done:
            continue
        lang = job["voice"][0]  # a = American English, b = British English
        if lang not in pipelines:
            pipelines[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", model=model)
        voice = pipelines[lang].load_voice(str(model_dir / "voices" / (job["voice"] + ".pt")))
        parts, words, offset = [], [], lead
        for result in pipelines[lang](job["text"], voice=voice, speed=job["speed"], split_pattern=r"\n+"):
            if result.audio is None:
                continue
            audio = result.audio.cpu().numpy()
            for token in result.tokens or []:
                if token.start_ts is None or token.end_ts is None or not any(c.isalnum() for c in token.text):
                    continue
                words.append([token.text, round(offset + float(token.start_ts), 3), round(offset + float(token.end_ts), 3)])
            parts.append(audio)
            offset += len(audio) / 24000
        audio = np.concatenate(parts) if parts else np.zeros(2400, dtype="float32")
        pad = np.zeros(int(24000 * lead), dtype="float32")
        # Written under a temporary name first, so another build never reads a half-written file.
        temp = cache / (name + f".{os.getpid()}.tmp.wav")
        sf.write(temp, np.concatenate([pad, audio, pad]), 24000, subtype="PCM_16")
        side = cache / (name + f".{os.getpid()}.tmp.json")
        side.write_text(json.dumps(words))
        os.replace(temp, cache / (name + ".wav"))
        os.replace(side, cache / (name + ".words.json"))
        done.add(name)

import wave
for job in jobs:
    path = cache / (key(job) + ".wav")
    with wave.open(str(path)) as handle:
        seconds = handle.getnframes() / handle.getframerate()
    print(json.dumps({"key": key(job), "file": str(path), "words": str(cache / (key(job) + ".words.json")), "seconds": round(seconds, 3), "cached": key(job) not in done}))
