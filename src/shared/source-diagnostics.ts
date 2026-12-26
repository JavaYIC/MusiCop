// Keep diagnostics local to a selection. Never carry upstream messages, track
// metadata, URLs, request parameters or credentials across IPC.
export type DiagnosticSource = 'gd' | 'fish' | 'lx' | 'kuwo' | 'kuwoDirect';
export type SourceIssue = 'no-match' | 'no-audio' | 'identity' | 'blocked' | 'short-media' |
  'invalid-media' | 'network' | 'timeout' | 'cooldown' | 'rate-limit' | 'request-limit';
export type MediaVerdict = 'ok' | 'cancelled' | 'short-media' | 'invalid-media' | 'network' | 'timeout' | 'blocked' | 'rate-limit';
export type ReportIssue = (issue: SourceIssue) => void;
export interface SourceNote { source: DiagnosticSource; issue: SourceIssue }

export function sourceError(error: unknown): SourceIssue {
  const status = error instanceof Error && 'status' in error ? Number(error.status) : 0;
  if (error instanceof Error && 'code' in error && error.code === 'ERR_RESTRICTED_ADDRESS') return 'blocked';
  if (status === 403 || status === 401 || status === 451) return 'blocked';
  if (status === 429) return 'rate-limit';
  if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
  return 'network';
}

export class SourceDiagnostics {
  private readonly notes = new Map<DiagnosticSource, Set<SourceIssue>>();

  constructor(previous: SourceNote[] = []) {
    for (const { source, issue } of previous) this.report(source)(issue);
  }

  report(source: DiagnosticSource): ReportIssue {
    return issue => {
      const issues = this.notes.get(source) ?? new Set();
      issues.add(issue);
      this.notes.set(source, issues);
    };
  }

  fallback(source: DiagnosticSource, issue: SourceIssue) {
    if (!this.notes.has(source)) this.report(source)(issue);
  }

  snapshot(): SourceNote[] {
    return Array.from(this.notes, ([source, issues]) => Array.from(issues, issue => ({ source, issue }))).flat();
  }
}
