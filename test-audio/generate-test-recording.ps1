# Generates a synthetic phone-call recording for testing the upload feature.
# Sequence: IVR menu -> keypad prompt -> hold queue -> live human agent.
# Output: test-audio/ivr-hold-human.wav (16 kHz, 16-bit, mono)

Add-Type -AssemblyName System.Speech

$outPath = Join-Path $PSScriptRoot 'ivr-hold-human.wav'
$sampleRate = 16000
$bitsPerSample = 16
$channels = 1
$bytesPerSample = $bitsPerSample / 8

$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
  $sampleRate,
  [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
  [System.Speech.AudioFormat.AudioChannel]::Mono
)

# Each segment: voice, rate, pause after (seconds), text
$segments = @(
  @{ voice = 'Microsoft David Desktop'; rate = -1; pause = 1.0;
     text = 'Thank you for calling Provider Services. This call may be recorded for quality purposes.' },
  @{ voice = 'Microsoft David Desktop'; rate = -1; pause = 0.6;
     text = 'For English, press 1. For Spanish, press 2.' },
  @{ voice = 'Microsoft David Desktop'; rate = -1; pause = 1.5;
     text = 'Please enter your member ID followed by the pound key.' },
  @{ voice = 'Microsoft David Desktop'; rate = -1; pause = 1.5;
     text = 'Please hold. Your call is important to us. All of our representatives are currently assisting other callers.' },
  @{ voice = 'Microsoft David Desktop'; rate = -1; pause = 1.5;
     text = 'Your estimated wait time is five minutes. Please stay on the line.' },
  @{ voice = 'Microsoft Zira Desktop'; rate = 0; pause = 0.8;
     text = 'Hi, thanks for holding. This is Megan. How can I help you today?' },
  @{ voice = 'Microsoft Zira Desktop'; rate = 0; pause = 0.5;
     text = 'Sure, I can help with that. May I have the patient name, please?' }
)

$pcm = New-Object System.IO.MemoryStream
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer

try {
  foreach ($seg in $segments) {
    $synth.SelectVoice($seg.voice)
    $synth.Rate = $seg.rate

    # Raw PCM at the explicit 16 kHz / 16-bit / mono format (no WAV header per segment).
    $segStream = New-Object System.IO.MemoryStream
    $synth.SetOutputToAudioStream($segStream, $format)
    $synth.Speak($seg.text)
    $synth.SetOutputToNull()

    $data = $segStream.ToArray()
    $segStream.Dispose()
    $pcm.Write($data, 0, $data.Length)

    $silenceBytes = [int]($seg.pause * $sampleRate * $bytesPerSample)
    $pcm.Write((New-Object byte[] $silenceBytes), 0, $silenceBytes)
  }
}
finally {
  $synth.Dispose()
}

$pcmBytes = $pcm.ToArray()
$pcm.Dispose()

$fs = [System.IO.File]::Create($outPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([System.Text.Encoding]::ASCII.GetBytes('RIFF'))
$bw.Write([uint32](36 + $pcmBytes.Length))
$bw.Write([System.Text.Encoding]::ASCII.GetBytes('WAVE'))
$bw.Write([System.Text.Encoding]::ASCII.GetBytes('fmt '))
$bw.Write([uint32]16)
$bw.Write([uint16]1)
$bw.Write([uint16]$channels)
$bw.Write([uint32]$sampleRate)
$bw.Write([uint32]($sampleRate * $channels * $bytesPerSample))
$bw.Write([uint16]($channels * $bytesPerSample))
$bw.Write([uint16]$bitsPerSample)
$bw.Write([System.Text.Encoding]::ASCII.GetBytes('data'))
$bw.Write([uint32]$pcmBytes.Length)
$bw.Write($pcmBytes)
$bw.Close()
$fs.Close()

Write-Output "Wrote $outPath ($([Math]::Round($pcmBytes.Length / ($sampleRate * $bytesPerSample), 1)) seconds of audio)"
