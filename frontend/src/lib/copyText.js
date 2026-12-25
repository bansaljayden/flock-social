/** Copies text, or throws. A browser inside another app can refuse the clipboard and still copy a
 *  selection. */
export const copyText = async (text, nav = navigator) => {
  try {
    await nav.clipboard.writeText(text);
    return;
  } catch { /* the selection below */ }
  const had = document.activeElement;
  const box = document.createElement('textarea');
  box.value = text;
  box.readOnly = true;
  box.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;-webkit-user-select:text;user-select:text';
  document.body.appendChild(box);
  let copied = false;
  try {
    box.focus({ preventScroll: true });
    box.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } finally {
    box.remove();
    if (had && had.focus) had.focus({ preventScroll: true });
  }
  if (!copied) throw new Error('The browser refused the copy');
};
