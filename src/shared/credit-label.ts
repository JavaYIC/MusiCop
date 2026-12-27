// Additional evidence for an exact-artist, <= 1 second match only. The caller
// still checks artist, duration, explicit status, identifiers and media.
const clean = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
const edition = /\b(?:live|remix|cover|acoustic|mix|demo|instrumental|explicit|clean|remaster(?:ed)?|version|edit|karaoke|deluxe|edition)\b|翻唱|现场|伴奏|重制|混音|改编|版|演唱会|串烧|纯音乐|合唱|清唱/iu;

export function hasEdition(value: unknown): boolean {
  return typeof value === 'string' && edition.test(value.normalize('NFKC'));
}

function versioned(s: string) {
  const match = /^(.+?)(?:\s*[-–—]\s*(live版?|新版)|\s*\(\s*(live版?|新版)\s*\)| (live版?|新版))$/u.exec(s);
  if (!match) return;
  const base = match[1].trim();
  if (!base || edition.test(base)) return;
  return { base, version: (match[2] || match[3] || match[4]) === '新版' ? 'new' : 'live' };
}

function soundtrack(album: string): string | undefined {
  const match = /^(?:《([^《》]{1,80})》|([^《》]{1,80}?))\s*影视原声大碟$/u.exec(album);
  if (match) return (match[1] || match[2]).trim();
}

function miniAlbum(album: string): string | undefined {
  return /^(?:1st|2nd|3rd|[4-9]th) mini album\s*:\s*([^:]{1,80})$/u.exec(album)?.[1].trim();
}

export function neutralCredit(title: string, album: string, candidateTitle: string, candidateAlbum: string): boolean {
  const values = [title, album, candidateTitle, candidateAlbum];
  if (values.some(s => typeof s !== 'string' || !s.trim() || s.length > 256 || /[\x00-\x1f\x7f]/u.test(s))) return false;
  const [name, release, other, disc] = values.map(clean);
  if (name === other && release === disc) return false;
  const a = versioned(name), b = versioned(other);
  if (a || b) return !!a && !!b && a.base === b.base && a.version === b.version && release === disc;
  if (edition.test(name) || edition.test(release) || edition.test(disc)) return false;
  if (name === other) return miniAlbum(release) === disc || miniAlbum(disc) === release;

  // A credit must follow the whole title. No partial, fuzzy or suffix-only matches.
  if (!other.startsWith(name)) return false;
  const suffix = other.slice(name.length);
  const collection = /^\s*[-–—]\s*[\p{Script=Han}]{2,8}概念创作集《([^《》]{1,80})》作品$/u.exec(suffix);
  if (collection) return !edition.test(suffix) && release === disc && collection[1] === release;

  const credit = /^\s*[-–—]\s*《([^《》]{1,80})》(网剧守护曲|剧场版动画主题曲)$/u.exec(suffix);
  if (!credit || edition.test(credit[1])) return false;
  if (credit[2] === '剧场版动画主题曲') return release === disc;
  return soundtrack(release) === credit[1] && soundtrack(disc) === credit[1];
}
