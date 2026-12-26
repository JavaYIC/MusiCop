import type { LyricCredit, SongComment } from './contracts.js';

type Row = Record<string, unknown>;
const row = (v: unknown): Row => v !== null && typeof v === 'object' ? v as Row : {};
const rows = (v: unknown): unknown[] => Array.isArray(v) ? v.slice(0, 30) : [];
const text = (v: unknown, max = 80) => typeof v === 'string' ? v.trim().slice(0, max) : '';

export function alternateTitle(entry: Row): { alias?: string } {
  const names = [entry.tns, entry.transNames, entry.alia, entry.alias]
    .flatMap(rows).map(value => text(value, 240)).filter(value => value && value !== entry.name);
  const alias = [...new Set(names)].join(' / ').slice(0, 240);
  return alias ? { alias } : {};
}

export function lyricCredits(data: Row): { credits?: LyricCredit[] } {
  const byName = new Map<string, Set<string>>();
  function add(role: string, name: string): void {
    if (!role || !name || byName.size >= 30) return;
    const roles = byName.get(name) ?? new Set<string>();
    roles.add(role);
    byName.set(name, roles);
  }
  for (const item of rows(data.roles)) {
    const role = row(item);
    for (const person of rows(role.artistMetaList)) {
      add(text(role.roleName ?? role.role, 32), text(row(person).artistName ?? row(person).name));
    }
  }
  for (const [key, role] of [['lyricUser', '歌词'], ['transUser', '翻译'], ['romaUser', '罗马音']]) {
    add(role, text(row(data[key]).nickname));
  }
  const credits = Array.from(byName, ([name, roles]) => ({ name, role: [...roles].join(' / ') }));
  return credits.length ? { credits } : {};
}

// Expose only display fields. Never forward raw responses or external links to the renderer.
export function publicComments(data: Row): SongComment[] {
  const seen = new Set<string>();
  const result: SongComment[] = [];
  for (const item of [...rows(data.hotComments), ...rows(data.comments)]) {
    const comment = row(item);
    const author = text(row(comment.user).nickname);
    const body = text(comment.content, 1000);
    const id = author + '\n' + body;
    if (!body || seen.has(id)) continue;
    seen.add(id);
    const count = comment.likedCount;
    const likes = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 0;
    result.push({ author, body, likes });
    if (result.length === 20) break;
  }
  return result;
}

export const projectLinks = {
  project: 'https://github.com/solstice23/refined-now-playing-netease',
  misans: 'https://hyperos.mi.com/font/',
  sans: 'https://github.com/adobe-fonts/source-han-sans/releases',
  serif: 'https://github.com/adobe-fonts/source-han-serif/releases',
} as const;

export type StageLink = keyof typeof projectLinks | 'cover';

// Browser hand-off is restricted to the project, font publishers and public artwork.
// Signed media URLs, redirects supplied in a query, other hosts and non-HTTPS schemes are excluded.
export function stageLink(kind: StageLink, cover?: string): string | undefined {
  if (typeof kind !== 'string') return;
  if (Object.hasOwn(projectLinks, kind)) return projectLinks[kind as keyof typeof projectLinks];
  if (kind !== 'cover' || typeof cover !== 'string' || cover.length > 2048) return;
  try {
    const url = new URL(cover);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^p\d+\.music\.126\.net$/.test(url.hostname) ||
        !/^\/[A-Za-z0-9_/-]+\.(jpe?g|png|webp|avif)$/i.test(url.pathname)) return;
    return url.origin + url.pathname;
  } catch { return; }
}
