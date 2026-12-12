"""Local narration with Kokoro-82M. Usage: tts.py <jobs.json> <model-folder> <cache-folder>

jobs.json is a list of {"text", "voice", "speed"}; one 24 kHz mono WAV is written per job, named by the
sha256 of (text, voice, speed, model revision), so repeated runs only generate what changed.
Prints one JSON line per job: {"key", "file", "seconds", "cached"}.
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

todo = [job for job in jobs if not (cache / (key(job) + ".wav")).exists()]
pipelines = {}
if todo:
    os.environ.setdefault("HF_HUB_OFFLINE", "1")  # everything needed is in the local model folder
    import numpy as np, soundfile as sf, torch
    from kokoro import KModel, KPipeline
    device = os.environ.get("KOKORO_DEVICE", "cpu")
    model = KModel(repo_id="hexgrad/Kokoro-82M", config=str(model_dir / "config.json"), model=str(model_dir / "kokoro-v1_0.pth")).to(device).eval()
    for job in todo:
        lang = job["voice"][0]  # a = American English, b = British English
        if lang not in pipelines:
            pipelines[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M", model=model)
        voice = pipelines[lang].load_voice(str(model_dir / "voices" / (job["voice"] + ".pt")))
        parts = [result.audio.cpu().numpy() for result in pipelines[lang](job["text"], voice=voice, speed=job["speed"], split_pattern=r"\n+") if result.audio is not None]
        audio = np.concatenate(parts) if parts else np.zeros(2400, dtype="float32")
        pad = np.zeros(int(24000 * 0.06), dtype="float32")  # a short cushion so words are never clipped at joins
        sf.write(cache / (key(job) + ".wav"), np.concatenate([pad, audio, pad]), 24000, subtype="PCM_16")

import wave
for job in jobs:
    path = cache / (key(job) + ".wav")
    with wave.open(str(path)) as handle:
        seconds = handle.getnframes() / handle.getframerate()
    print(json.dumps({"key": key(job), "file": str(path), "seconds": round(seconds, 3), "cached": job not in todo}))
