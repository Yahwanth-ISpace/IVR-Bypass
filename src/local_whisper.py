import json
import os
import re
import subprocess
import sys
import numpy as np
import imageio_ffmpeg
import whisper

HOLD_RE = re.compile(
    r"please hold|stay on the line|transfer|estimated wait|your call is important",
    re.I,
)
DISFLUENCY_RE = re.compile(r"\b(um+|uh+|erm|hmm|let me see|one second|hold on)\b", re.I)


def load_audio_ffmpeg(file_path: str, sr: int = 16000) -> np.ndarray:
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    cmd = [
        ffmpeg,
        "-nostdin",
        "-threads",
        "0",
        "-i",
        file_path,
        "-f",
        "s16le",
        "-ac",
        "1",
        "-acodec",
        "pcm_s16le",
        "-ar",
        str(sr),
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=True)
    return np.frombuffer(proc.stdout, np.int16).flatten().astype(np.float32) / 32768.0


def _f0(frame, sr):
    frame = frame - frame.mean()
    energy = float(np.sqrt(np.mean(frame * frame)))
    if energy < 0.02 or len(frame) < sr // 70:
        return None
    corr = np.correlate(frame, frame, mode="full")
    corr = corr[len(corr) // 2 :]
    min_lag = int(sr / 400)
    max_lag = min(int(sr / 70), len(corr) - 1)
    if max_lag <= min_lag:
        return None
    lag = min_lag + int(np.argmax(corr[min_lag:max_lag]))
    if corr[0] <= 0 or corr[lag] < 0.35 * corr[0]:
        return None
    return sr / lag


def measure_voice(audio, sr, start, end, text):
    """Acoustic cues that separate a live person from a studio IVR prompt."""
    a = int(start * sr)
    b = max(a + 1, int(end * sr))
    clip = audio[a:b]
    reasons = []
    if len(clip) < int(0.35 * sr):
        return {"score": 40, "reasons": ["too-short"], "noise": 0, "pauseCv": 0, "f0": 0, "f0Std": 0}

    frame = int(0.02 * sr)
    count = len(clip) // frame
    rms = np.array(
        [float(np.sqrt(np.mean(clip[i * frame : (i + 1) * frame] ** 2))) for i in range(count)]
    )
    if not len(rms):
        return {"score": 40, "reasons": ["silent"], "noise": 0, "pauseCv": 0, "f0": 0, "f0Std": 0}

    cutoff = max(0.012, float(np.percentile(rms, 70)) * 0.4)
    speech = rms >= cutoff
    quiet = rms[~speech]
    noise = float(np.median(quiet)) if len(quiet) else float(np.percentile(rms, 10))

    pauses = []
    run = 0
    for voiced in speech:
        if not voiced:
            run += 1
        elif run:
            pauses.append(run * 20)
            run = 0
    pauses = [p for p in pauses if p >= 120]
    pause_cv = 0.0
    if len(pauses) >= 2:
        pause_cv = float(np.std(pauses) / max(1.0, np.mean(pauses)))
    breaths = sum(1 for p in pauses if p >= 280)

    f0s = []
    hop = int(0.04 * sr)
    win = int(0.05 * sr)
    for pos in range(0, max(1, len(clip) - win), hop):
        value = _f0(clip[pos : pos + win], sr)
        if value:
            f0s.append(value)
    f0 = float(np.median(f0s)) if f0s else 0.0
    f0_std = float(np.std(f0s)) if len(f0s) >= 3 else 0.0

    if breaths:
        reasons.append("breath-pause")
    if pause_cv >= 0.45:
        reasons.append("uneven-pauses")
    if f0_std >= 18:
        reasons.append("pitch-movement")
    if DISFLUENCY_RE.search(text or ""):
        reasons.append("disfluency")

    return {
        "score": 40,
        "reasons": reasons,
        "noise": round(noise, 5),
        "pauseCv": round(pause_cv, 3),
        "f0": round(f0, 1),
        "f0Std": round(f0_std, 1),
    }


def score_against_ivr(segments):
    """Compare each segment with the voice heard before the hold."""
    baseline = [s["voice"] for s in segments if not s.get("afterHold")]
    baseline = [v for v in baseline if v.get("f0")]
    if not baseline:
        return
    noise0 = float(np.median([v["noise"] for v in baseline]))
    f0_0 = float(np.median([v["f0"] for v in baseline]))
    std0 = float(np.median([v["f0Std"] for v in baseline]))
    for seg in segments:
        voice = seg["voice"]
        if not seg.get("afterHold"):
            voice["score"] = 15
            voice["reasons"] = ["matches-ivr-phase"]
            continue
        score = 25
        reasons = list(voice["reasons"])
        if voice["noise"] > max(0.004, noise0 * 2.5):
            score += 30
            reasons.append("live-room-noise")
        if f0_0 and voice["f0"] and abs(voice["f0"] - f0_0) >= 25:
            score += 25
            reasons.append("different-pitch")
        if voice["f0Std"] >= std0 + 8:
            score += 15
        if voice["pauseCv"] >= 0.45:
            score += 15
        if "disfluency" in reasons or "breath-pause" in reasons:
            score += 10
        voice["score"] = int(max(0, min(100, score)))
        voice["reasons"] = reasons


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Audio file path is required"}))
        sys.exit(1)

    audio_path = sys.argv[1]
    model_name = os.environ.get("WHISPER_MODEL", "base.en")
    audio = load_audio_ffmpeg(audio_path)
    model = whisper.load_model(model_name)
    result = model.transcribe(audio, language="en", fp16=False)

    segments = []
    after_hold = False
    for seg in result.get("segments", []):
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", start))
        item = {
            "start": round(start, 2),
            "end": round(end, 2),
            "text": text,
            "afterHold": after_hold,
            "voice": measure_voice(audio, 16000, start, end, text),
        }
        segments.append(item)
        if HOLD_RE.search(text):
            after_hold = True
    score_against_ivr(segments)
    for item in segments:
        item.pop("afterHold", None)

    print(json.dumps({"model": model_name, "segments": segments}))


if __name__ == "__main__":
    main()
