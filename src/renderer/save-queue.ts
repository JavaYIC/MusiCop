/** At most one IPC call in flight. Each snapshot fully supersedes the previous one. */
export class SaveQueue<T extends object> {
  private next?: T;
  private running?: Promise<void>;
  private failed = false;

  constructor(
    private readonly write: (value: T) => Promise<void>,
    private readonly onFailureChange: (failed: boolean) => void,
  ) {}

  submit(value: T): void {
    this.next = value;
    void this.retry();
  }

  get unsettled(): boolean { return Boolean(this.running || this.next || this.failed); }

  async flush(): Promise<boolean> {
    await this.retry();
    while (this.running) await this.running;
    return !this.failed && !this.next;
  }

  retry(): Promise<void> {
    if (this.running) return this.running;
    if (!this.next) return Promise.resolve();
    this.running = this.drain().finally(() => {
      this.running = undefined;
      if (this.next && !this.failed) void this.retry();
    });
    return this.running;
  }

  private async drain(): Promise<void> {
    while (this.next) {
      const value = this.next;
      this.next = undefined;
      try {
        await this.write(value);
        if (this.failed) {
          this.failed = false;
          this.onFailureChange(false);
        }
      } catch {
        if (this.next) continue;
        this.next = value;
        this.failed = true;
        this.onFailureChange(true);
        return;
      }
    }
  }
}

// One section can be edited again while another is still writing. Check all
// queues together before acknowledging a close or handing off to the updater.
export async function flushSaves(...queues: Pick<SaveQueue<object>, 'flush' | 'unsettled'>[]): Promise<boolean> {
  do {
    const results = await Promise.all(queues.map(queue => queue.flush()));
    if (results.includes(false)) return false;
  } while (queues.some(queue => queue.unsettled));
  return true;
}
