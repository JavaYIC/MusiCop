import type { DiagnosticSource, SourceNote } from '../shared/source-diagnostics.js';
import { get } from './dom.js';
import { localize } from './i18n.js';

export function bindSourceDialog(current: () => SourceNote[] | undefined): void {
  const dialog = get<HTMLDialogElement>('source-dialog');
  const list = get('source-details');
  const open = () => {
    const notes = current();
    if (!notes?.length) return;
    const rows = new Map<DiagnosticSource, HTMLElement>();
    list.replaceChildren();
    for (const { source, issue } of notes) {
      let detail = rows.get(source);
      if (!detail) {
        const heading = document.createElement('dt');
        localize(heading, `source.${source}`);
        detail = document.createElement('dd');
        rows.set(source, detail);
        list.append(heading, detail);
      }
      const line = document.createElement('div');
      localize(line, `source.${issue}`);
      detail.append(line);
    }
    dialog.showModal();
  };
  for (const prefix of ['', 'library-']) get(prefix + 'playback-diagnose').addEventListener('click', open);
}
