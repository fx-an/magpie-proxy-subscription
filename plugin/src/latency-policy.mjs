// Subscription metadata may choose an HTTP(S) destination, never a controller
// endpoint, launch option, credential or request body.
export const defaultLatencyURL = 'http://www.gstatic.com/generate_204';
export function latencyURL(value = defaultLatencyURL) {
  if (typeof value !== 'string' || value.length > 2048 ||
    /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(value)) throw new Error('INVALID_TEST_URL');
  let url;
  try { url = new URL(value); } catch { throw new Error('INVALID_TEST_URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname ||
    url.username || url.password || url.hash) throw new Error('INVALID_TEST_URL');
  return url.href;
}
export function nodeTestId(selected, group) {
  return `node/${selected.source}/${selected.revision}/${selected.node}${group === undefined ? '' : `/group/${group}`}`;
}
