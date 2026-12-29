import { computed, ref, shallowRef, watch } from 'vue';
import type { CatalogPage } from '../../shared/discovery.js';

// Each visible catalog owns its results. Never append a reply to another
// category, or let a failed refresh erase a page the user can still play.
export function useCatalog<T extends { id: string }>(
  active: () => boolean,
  key: () => string,
  load: (cursor: number) => Promise<CatalogPage<T>>,
) {
  const items = shallowRef<T[]>([]);
  const busy = ref(false);
  const failure = ref<'more' | 'refresh'>();
  const next = ref<number>();
  let generation = 0;
  let expires = 0;
  let selection: string | undefined;

  async function read(append = false) {
    if (!active() || busy.value || (append && next.value === undefined)) return;
    const ticket = ++generation;
    const cursor = append ? next.value! : 0;
    busy.value = true;
    failure.value = undefined;
    try {
      const page = await load(cursor);
      if (ticket !== generation || !active() || key() !== selection) return;
      const existing = new Set(append ? items.value.map(item => item.id) : []);
      const batch = page.items.filter(item => !existing.has(item.id));
      items.value = append ? items.value.concat(batch) : batch;
      // A page of paid episodes may contain no public items. If the server
      // advanced, the listener can still request the following page.
      next.value = (batch.length || !page.items.length) && page.next !== cursor ? page.next : undefined;
      expires = Date.now() + 10 * 60_000;
    } catch {
      if (ticket === generation) failure.value = append ? 'more' : 'refresh';
    } finally {
      if (ticket === generation) busy.value = false;
    }
  }

  watch([active, key], ([visible, current]) => {
    generation++;
    busy.value = false;
    if (current !== selection) {
      selection = current;
      items.value = [];
      next.value = undefined;
      expires = 0;
      failure.value = undefined;
    }
    if (visible && Date.now() >= expires && !failure.value) void read();
  }, { immediate: true });

  return {
    items, busy, failure, more: computed(() => next.value !== undefined),
    refresh: () => read(), advance: () => read(failure.value !== 'refresh'),
  };
}
