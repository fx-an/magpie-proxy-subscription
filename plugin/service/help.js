(() => {
  const openers = new WeakMap();
  function open(id, opener = document.activeElement) {
    const dialog = document.getElementById(id);
    if (!dialog || dialog.open) return;
    for (const other of document.querySelectorAll('dialog[open]')) other.close();
    openers.set(dialog, opener);
    dialog.showModal();
  }
  for (const button of document.querySelectorAll('[data-open-help], [data-open-dialog]')) {
    button.addEventListener('click', () => open(button.hasAttribute('data-open-help') ? 'help-dialog' : button.dataset.openDialog, button));
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    for (const button of dialog.querySelectorAll('[data-close-dialog]')) button.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
        .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    });
    dialog.addEventListener('close', () => { if (!document.querySelector('dialog[open]')) openers.get(dialog)?.focus(); });
  }
  document.getElementById('close-help').addEventListener('click', () => document.getElementById('help-dialog').close());
  globalThis.mpsDialogs = Object.freeze({ open });
})();
