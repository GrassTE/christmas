/**
 * Clipboard helper: async Clipboard API when available, then a hidden
 * textarea + execCommand fallback for older or permission-limited browsers.
 * Never throws; callers show a toast and can fall back to selecting text.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied / not focused — try the legacy path below.
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    area.style.fontSize = '16px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
    return ok;
  } catch {
    return false;
  }
}

/** Select the text inside an element so the user can copy it manually. */
export function selectElementText(element: HTMLElement | null): void {
  if (!element) return;
  try {
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    // Selection is a courtesy fallback; ignore failures.
  }
}
