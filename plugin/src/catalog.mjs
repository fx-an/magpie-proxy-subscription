import { latencyURL } from './latency-policy.mjs';
// The ordered node list binds group indices to a specific revision. Legacy
// catalogs have no metadata and keep their original digest and node IDs.
function digest(secrets, rows, metadata) {
  const entries = rows.map(({ id, name }) => [id, name]);
  return secrets.digest(JSON.stringify(metadata === null ? entries : [entries, metadata]));
}

export function sealCatalog(secrets, source, revision, rows, groups, report) {
  const parser = groups?.some(group => group.testURL !== undefined) ? 4 : report ? 3 :
    groups?.some(group => group.members.some(member => member.builtin !== undefined)) ? 2 : 1;
  const metadata = groups === undefined ? null : JSON.stringify({ parser, groups, ...(report ? { report } : {}) });
  return {
    digest: digest(secrets, rows, metadata),
    metadata: metadata === null ? null : secrets.seal(`catalog/${source}/${revision}`, metadata),
  };
}

export function readCatalogDetails(secrets, revisionRow, rows) {
  const { source, revision, metadata } = revisionRow;
  const text = metadata === null ? null : secrets.open(`catalog/${source}/${revision}`, metadata);
  if (!rows.length || digest(secrets, rows, text) !== revisionRow.digest) throw new Error('INVALID_SNAPSHOT');
  if (text === null) return { groups: [] };
  const { parser, groups, report } = JSON.parse(text);
  if (![1, 2, 3, 4].includes(parser)) throw new Error('UNSUPPORTED_CATALOG');
  if ((parser === 3 || parser === 4 && report) && (!report || !Array.isArray(report.issues) || report.issues.length > 100 ||
    !['total','imported','skipped','duplicates','skippedGroups','skippedMembers','issueCount'].every(
      field => Number.isSafeInteger(report[field]) && report[field] >= 0) ||
    report.total !== report.imported + report.skipped + report.duplicates ||
    report.imported !== rows.length || report.issueCount < report.issues.length ||
    report.issues.some(item => !['node','group','member'].includes(item.kind) ||
      !Number.isSafeInteger(item.index) || item.index < 0 ||
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(item.code) ||
      item.member !== undefined && (!Number.isSafeInteger(item.member) || item.member < 0))))
    throw new Error('INVALID_SNAPSHOT');
  return { ...(report && parser >= 3 ? { report } : {}), groups: groups.map(({ name, type, members, testURL }, index) => ({
    source, revision, index, name, type,
    ...(parser === 4 && testURL !== undefined ? { testURL: latencyURL(testURL) } : {}),
    members: members.map(ref => ref.builtin !== undefined ? { builtin: ref.builtin } :
      ref.group === undefined ? { node: rows[ref.node].id } : { group: ref.group }),
  })) };
}

export function readCatalog(secrets, revisionRow, rows) {
  return readCatalogDetails(secrets, revisionRow, rows).groups;
}
