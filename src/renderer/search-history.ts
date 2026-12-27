import { get } from './dom.js';
import { clearLocalization, getLanguage, localize, localizeAttribute, onLanguageChange, t } from './i18n.js';
import type { Library } from './library.js';
import type { RendererMusicApi, SearchHint } from '../shared/contracts.js';
import { demoSongs } from '../shared/demo.js';

export function bindSearch(library: Library, search: (query: string) => void) {
  const input = get<HTMLInputElement>('search-input');
  const form = get<HTMLFormElement>('search-form');
  const popup = get('search-history');
  const anchor = form.parentElement!;
  let hint: SearchHint | undefined;
  function updateHint(): void {
    if (hint) {
      clearLocalization(input, 'placeholder');
      input.placeholder = getLanguage() === 'zh-CN' ? hint.display : hint.query;
      input.required = false;
      return;
    }
    const ems = input.clientWidth / Number.parseFloat(getComputedStyle(input).fontSize);
    const key = ems < 11.5 ? 'ui.compactSearch' : ems < 16.5 ? 'ui.searchLabel' : 'ui.searchPlaceholder';
    if (input.dataset.i18nPlaceholder !== key) localizeAttribute(input, 'placeholder', key);
  }
  const size = new ResizeObserver(updateHint);
  size.observe(input);
  async function recommend(loadHint?: RendererMusicApi['searchHint']): Promise<void> {
    if (!loadHint) return;
    // No keystrokes or listening history are sent to the recommendation service.
    const result = await loadHint().catch(() => undefined);
    const sample = demoSongs[new Date().getDate() % demoSongs.length];
    hint = result ?? { display: sample.title, query: sample.title };
    size.disconnect();
    onLanguageChange(updateHint);
    updateHint();
  }
  const options = document.createElement('div');
  options.id = 'search-options';
  options.setAttribute('role', 'listbox');
  input.setAttribute('aria-controls', options.id);
  const heading = document.createElement('div');
  heading.className = 'history-heading';
  const caption = document.createElement('span');
  caption.id = 'search-history-heading';
  localize(caption, 'app.recentSearches');
  options.setAttribute('aria-labelledby', caption.id);
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'text-button';
  localize(clear, 'app.clearSearches');
  heading.append(caption, clear);
  popup.replaceChildren(heading, options);
  let active = -1;
  let matches: string[] = [];

  function highlight(index: number): void {
    options.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const selected = options.children[index];
    if (selected) {
      selected.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', selected.id);
      selected.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function close(): void {
    highlight(-1);
    popup.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  }

  function submit(value: string): void {
    const query = value.trim();
    if (!query) {
      input.setCustomValidity(t('app.invalidSearch'));
      input.reportValidity();
      return;
    }
    input.setCustomValidity('');
    close();
    library.rememberSearch(query);
    search(query);
    input.blur();
  }

  function open(): void {
    const term = input.value.trim().toLowerCase();
    matches = library.value.searchHistory.filter(value => value.toLowerCase().includes(term));
    if (!matches.length) { close(); return; }
    highlight(-1);
    options.replaceChildren(...matches.map((query, index) => {
      const item = document.createElement('div');
      item.id = 'search-option-' + index;
      item.className = 'search-history-item';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      item.textContent = query;
      item.addEventListener('click', () => submit(query));
      return item;
    }));
    popup.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (hint && input.value === '' && active < 0) {
      input.value = hint.query;
      input.focus();
      close();
      return;
    }
    submit(matches[active] ?? input.value);
  });
  input.addEventListener('focus', open);
  input.addEventListener('input', () => { input.setCustomValidity(''); open(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && !popup.hidden) {
      event.stopPropagation();
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      submit(matches[active]);
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    if (popup.hidden) open();
    if (popup.hidden) return;
    event.preventDefault();
    highlight(active === -1 && step < 0 ? matches.length - 1 : (active + step + matches.length) % matches.length);
  });
  clear.addEventListener('click', () => {
    library.clearSearches();
    options.replaceChildren();
    close();
    input.focus();
  });
  popup.addEventListener('mousedown', event => event.preventDefault());
  anchor.addEventListener('focusout', event => {
    if (!(event.relatedTarget instanceof Node) || !anchor.contains(event.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', event => {
    if (event.target instanceof Node && !anchor.contains(event.target)) close();
  });
  return { close, recommend, get open() { return !popup.hidden; } };
}
