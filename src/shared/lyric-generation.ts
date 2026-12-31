import type { SongSource } from './contracts.js';

export interface GenerationInput {
  source: SongSource;
  id: string;
  title: string;
  artist: string;
  durationMs: number;
  primary: string;
}

export interface GenerationStatus {
  configured: boolean;
  libraryConfigured: boolean;
  state: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
  source?: SongSource;
  id?: string;
  phase?: 'locating' | 'fetching' | 'separation' | 'alignment';
  method?: 'import' | 'local' | 'cache' | 'online' | 'file';
  error?: 'input' | 'runtime' | 'audio' | 'pipeline' | 'result' | 'busy';
}

export const generationAudioExtensions = ['mp3', 'flac', 'm4a', 'wav', 'ogg', 'opus', 'aac'];

export type GenerationAction =
  | { type: 'status' | 'cancel' | 'engine' | 'library' }
  | { type: 'manual' | 'automatic' | 'lookup' | 'pick'; input: GenerationInput };

export interface GenerationApi {
  lyricGeneration(action: GenerationAction): Promise<GenerationStatus & { yrc?: string }>;
}
