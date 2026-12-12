#!/bin/zsh
# Sets up local narration and video building in this folder. Safe to run again: finished steps are skipped.
# Needs Homebrew. Nothing here uses a paid or hosted service.
set -e
cd "$(dirname "$0")"
export UV_PYTHON_INSTALL_DIR="$PWD/.python" UV_CACHE_DIR="$PWD/.uv-cache" HF_HOME="$PWD/.hf-cache"

# The machine's own settings: copied from the example once, then edited by hand (brand name, Playwright and Chrome paths).
if [ ! -f media.config.json ]; then
  cp media.config.example.json media.config.json
  echo "Created media.config.json. Set \"brand\", \"playwright\" and \"logo\" in it before building a video."
fi

for tool in uv espeak-ng ffmpeg whisper-cpp; do
  brew list "$tool" >/dev/null 2>&1 || brew install "$tool"
done

[ -x .venv/bin/python ] || uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.lock.txt

[ -f kokoro-model/kokoro-v1_0.pth ] || .venv/bin/python pipeline/download_model.py media.config.json kokoro-model

# Only used to check the narration (speech back to text). Skip with: SKIP_WHISPER=1 ./setup.sh
if [ -z "$SKIP_WHISPER" ] && [ ! -f whisper-model/ggml-small.en.bin ]; then
  mkdir -p whisper-model
  curl -L --fail -o whisper-model/ggml-small.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
fi

echo "Ready. Build a lesson video with:"
echo "  node pipeline/build-lesson-video.mjs <scenes.json> <output-folder>"
