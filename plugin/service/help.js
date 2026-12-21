(() => {
  const dialog = document.getElementById('help-dialog');
  let opener;
  for (const button of document.querySelectorAll('[data-open-help]')) {
    button.addEventListener('click', () => {
      opener = button;
      if (!dialog.open) dialog.showModal();
    });
  }
  document.getElementById('close-help').addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
      .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length);
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  });
  dialog.addEventListener('close', () => opener?.focus());
})();
