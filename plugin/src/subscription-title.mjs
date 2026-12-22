// Only a bounded display label crosses the response metadata boundary.
export function subscriptionTitle(headers = {}) {
  const safe = value => {
    if (typeof value !== 'string' || value.length > 512) return null;
    value = value.trim();
    return value && value.length <= 120 &&
      !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|:\/\/|[<>]/u.test(value) ? value : null;
  };
  let title = headers['profile-title'];
  if (typeof title === 'string' && title.startsWith('base64:')) {
    const encoded = title.slice(7);
    try {
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error();
      title = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(encoded, 'base64'));
    } catch { title = null; }
  }
  if (safe(title)) return safe(title);
  const disposition = headers['content-disposition'];
  if (typeof disposition !== 'string' || disposition.length > 2048) return null;
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;\s]+)/i.exec(disposition);
  const regular = /(?:^|;)\s*filename\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(disposition);
  let filename;
  try { filename = extended ? decodeURIComponent(extended[1]) : regular?.[1] ?? regular?.[2]; }
  catch { return null; }
  if (typeof filename !== 'string' || /[/\\]/.test(filename)) return null;
  return safe(filename.replace(/\.(?:ya?ml|json|txt)$/i, ''));
}
