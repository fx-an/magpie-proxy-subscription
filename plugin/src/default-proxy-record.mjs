const phases = new Set(['applying', 'active', 'conflict', 'unknown']);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const text = value => typeof value === 'string' && value.length <= 8192 && !/[\u0000-\u001f\u007f]/.test(value);
const managed = value => typeof value === 'string' &&
  /^http:\/\/magpie:[A-Za-z0-9_-]{43}@127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(value) &&
  Number(new URL(value).port) <= 65535;

export function defaultProxyRecord(value) {
  if (!value || Object.keys(value).sort().join(',') !==
      'desired,exitId,managed,needsReview,original,pendingExitId,phase,restoring' ||
      !identifier(value.exitId) || value.pendingExitId !== null && !identifier(value.pendingExitId) ||
      !text(value.original) || !managed(value.managed) || !phases.has(value.phase) ||
      typeof value.needsReview !== 'boolean' || typeof value.restoring !== 'boolean' ||
      value.desired !== null && !text(value.desired) ||
      value.desired === null && (value.pendingExitId !== null || value.restoring || value.phase === 'applying') ||
      value.desired !== null && (value.restoring ? value.desired !== value.original || value.pendingExitId !== null :
        !managed(value.desired) || !value.pendingExitId) ||
      value.phase === 'active' && value.desired !== null)
    throw new Error('DEFAULT_PROXY_DATA_INVALID');
  return value;
}

export function readDefaultProxyRow(secrets, row) {
  if (!row) return null;
  let value;
  try { value = defaultProxyRecord(JSON.parse(secrets.open(`default-proxy/${row.generation}`, row.payload))); }
  catch { throw new Error('DEFAULT_PROXY_DATA_INVALID'); }
  if (value.exitId !== row.exit_id || value.pendingExitId !== row.pending_exit_id ||
      value.needsReview !== Boolean(row.needs_review)) throw new Error('DEFAULT_PROXY_DATA_INVALID');
  return { ...value, generation: row.generation };
}
