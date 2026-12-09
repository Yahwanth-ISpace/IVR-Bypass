import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'local_whisper.py');

export function transcribeLocalWhisper(buffer, filename = 'recording.wav') {
  const ext = path.extname(filename) || '.wav';
  const tempFile = path.join(os.tmpdir(), `ivr-whisper-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  fs.writeFileSync(tempFile, buffer);

  return new Promise((resolve, reject) => {
    const child = spawn('python', [scriptPath, tempFile], {
      windowsHide: true,
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      fs.rmSync(tempFile, { force: true });
      reject(error);
    });
    child.on('close', (code) => {
      fs.rmSync(tempFile, { force: true });
      if (code !== 0) {
        return reject(new Error(stderr.trim() || `Local Whisper exited with code ${code}`));
      }
      try {
        const lines = stdout.trim().split(/\r?\n/);
        const parsed = JSON.parse(lines[lines.length - 1]);
        resolve(parsed);
      } catch (error) {
        reject(new Error(`Could not parse Whisper output: ${error.message}`));
      }
    });
  });
}
