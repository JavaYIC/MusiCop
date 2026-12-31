import { spawn } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generationAudioExtensions, type GenerationInput, type GenerationStatus } from '../../shared/lyric-generation.js';

export interface Engine {
  root: string;
  python: string;
  script: string;
}

type Phase = NonNullable<GenerationStatus['phase']>;

function localPath(value: string): boolean {
  return typeof value === 'string' && path.isAbsolute(value) && !/^[/\\]{2}/.test(value) &&
    !value.includes('\0') && (process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(value));
}

// Only native directory pickers supply these paths. Never concatenate a title,
// a command, or a path from a renderer into an executable or worker argument.
export function localFolder(value: string): string | undefined {
  if (!localPath(value)) return;
  try {
    if (!lstatSync(value).isDirectory()) return;
    const root = realpathSync.native(value);
    if (localPath(root)) return root;
  } catch { /* Drive may be disconnected. */ }
}

export function resolveEngine(directory: string): Engine | undefined {
  const root = localFolder(directory);
  if (!root) return;
  function present(file: string): boolean {
    try { return lstatSync(file).isFile(); } catch { return false; }
  }
  const script = path.join(root, 'musio_pipeline.py');
  if (!present(script) || !present(path.join(root, 'pipeline', 'separate.py'))) return;
  for (const name of ['runtime-gpu', 'runtime']) {
    const runtime = path.join(root, name);
    const python = path.join(runtime, process.platform === 'win32' ? 'python.exe' : 'bin/python3');
    if (localFolder(runtime) === runtime && present(python)) return { root, python, script };
  }
}

export async function validAudioFile(file: string): Promise<boolean> {
  if (!localPath(file) || !generationAudioExtensions.includes(path.extname(file).slice(1).toLowerCase())) return false;
  const info = await lstat(file).catch(() => undefined);
  return !!info?.isFile() && info.nlink === 1 && info.size > 0 && info.size <= 512 * 1024 * 1024;
}

// Keep application, cloud and account environment variables out of the worker.
function workerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8',
    HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
  };
  for (const key of ['PATH', 'SystemRoot', 'SystemDrive', 'WINDIR', 'USERPROFILE', 'APPDATA',
    'LOCALAPPDATA', 'TEMP', 'TMP', 'HOME', 'LANG', 'CUDA_PATH', 'ProgramFiles', 'ProgramFiles(x86)']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function worker(
  engine: Engine, args: string[], signal: AbortSignal, timeoutMs: number, line: (text: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const win = process.platform === 'win32';
    const child = spawn(engine.python, args, {
      cwd: engine.root, windowsHide: true, detached: !win, shell: false, env: workerEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let terminated = false;
    function terminate() {
      if (terminated || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
      terminated = true;
      // The supervisor starts its own model processes. Stop just this task tree.
      if (win && process.env.SystemRoot) {
        const killer = spawn(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
          ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
        killer.on('exit', code => { if (code !== 0) child.kill(); });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
      }
    }
    signal.addEventListener('abort', terminate, { once: true });
    const timer = setTimeout(terminate, timeoutMs);
    let pending = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const rows = (pending + chunk).split(/\r?\n/);
      pending = rows.pop() ?? '';
      if (pending.length > 32_768) pending = '';
      for (const row of rows) if (row.length <= 32_768) line(row);
    });
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', terminate);
      if (code === 0 && !terminated && !signal.aborted) resolve();
      else reject(new Error('SOFA did not complete'));
    });
  });
}

// Reuse the installed runtime's own audio reader before loading a large model.
// The selected path is a positional argument, never interpolated into code.
export async function matchesDuration(
  engine: Engine, file: string, expectedMs: number, signal: AbortSignal,
): Promise<boolean> {
  let actual = 0;
  await worker(engine, ['-B', '-I', '-c',
    'import sys,mutagen; print(round(mutagen.File(sys.argv[1]).info.length*1000))', file],
  signal, 15_000, row => { if (/^\d+$/.test(row)) actual = Number(row); });
  return actual > 0 && Math.abs(actual - expectedMs) <= Math.min(3000, expectedMs * 0.05);
}

export async function runSofa(
  engine: Engine, input: GenerationInput, audioPath: string,
  signal: AbortSignal, onPhase: (phase: Phase) => void,
): Promise<unknown> {
  const base = path.resolve(tmpdir());
  const folder = await mkdtemp(path.join(base, 'musicop-sofa-'));
  const request = path.join(folder, 'request.json');
  const output = path.join(folder, 'verified.json');
  try {
    await writeFile(request, JSON.stringify({ audioPath, lrc: input.primary, title: input.title }),
      { flag: 'wx', mode: 0o600 });
    await worker(engine, ['-B', engine.script, '--request', request, '--output', output,
      '--work-dir', path.join(folder, 'work'), '--device', 'auto', '--no-review'],
    signal, 30 * 60_000, row => {
      if (!row.startsWith('MUSIO_PROGRESS ')) return;
      try {
        const event = JSON.parse(row.slice('MUSIO_PROGRESS '.length));
        if (event?.schemaVersion === 1 && (event.phase === 'separation' || event.phase === 'alignment')) {
          onPhase(event.phase);
        }
      } catch { /* Use the final, validated timeline even if progress is missing. */ }
    });
    signal.throwIfAborted();
    const info = await lstat(output);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Invalid output');
    return JSON.parse(await readFile(output, 'utf8'));
  } finally {
    // Only the private scratch folder can be removed, never the selected audio.
    if (path.dirname(folder) === base && /^musicop-sofa-[a-zA-Z0-9]{6}$/.test(path.basename(folder))) {
      await rm(folder, { recursive: true, force: true, maxRetries: 2 });
    }
  }
}
