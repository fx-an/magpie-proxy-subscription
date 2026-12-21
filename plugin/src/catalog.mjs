// The ordered node list binds group indices to a specific revision. Legacy
// catalogs have no metadata and keep their original digest and node IDs.
function digest(secrets, rows, metadata) {
  const entries = rows.map(({ id, name }) => [id, name]);
  return secrets.digest(JSON.stringify(metadata === null ? entries : [entries, metadata]));
}

export function sealCatalog(secrets, source, revision, rows, groups) {
  const parser = groups?.some(group => group.members.some(member => member.builtin !== undefined)) ? 2 : 1;
  const metadata = groups === undefined ? null : JSON.stringify({ parser, groups });
  return {
    digest: digest(secrets, rows, metadata),
    metadata: metadata === null ? null : secrets.seal(`catalog/${source}/${revision}`, metadata),
  };
}

export function readCatalog(secrets, revisionRow, rows) {
  const { source, revision, metadata } = revisionRow;
  const text = metadata === null ? null : secrets.open(`catalog/${source}/${revision}`, metadata);
  if (!rows.length || digest(secrets, rows, text) !== revisionRow.digest) throw new Error('INVALID_SNAPSHOT');
  if (text === null) return [];
  const { parser, groups } = JSON.parse(text);
  if (parser !== 1 && parser !== 2) throw new Error('UNSUPPORTED_CATALOG');
  return groups.map(({ name, type, members }, index) => ({
    source, revision, index, name, type,
    members: members.map(ref => ref.builtin !== undefined ? { builtin: ref.builtin } :
      ref.group === undefined ? { node: rows[ref.node].id } : { group: ref.group }),
  }));
}
