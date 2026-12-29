export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The desktop session denies permission requests. Copy only the explicit
    // selection on the current gesture; no clipboard read or permission grant.
    const input = document.createElement('textarea');
    const previous = document.activeElement;
    input.className = 'stage-copy-buffer';
    input.readOnly = true;
    input.value = text;
    document.body.append(input);
    input.select();
    try { return document.execCommand('copy'); }
    catch { return false; }
    finally {
      input.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
  }
}
