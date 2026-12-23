// Shared allowlist for authenticated, read-only page and control views.
export function publicState(store, runtime) {
  const data = store.view();
  const sources = data.sources.map(row => ({
    id: row.id,
    name: row.name,
    autoName: Boolean(row.auto_name),
    generation: row.generation,
    revision: row.revision,
    status: row.status,
    last_error: /^[A-Z][A-Z0-9_]{0,63}$/.test(row.last_error ?? '') ? row.last_error : null,
    attempted: row.attempted,
    succeeded: row.succeeded,
    refresh_interval_ms: row.refresh_interval_ms,
    next_refresh_at: row.next_refresh_at,
    ...(row.importReport ? { importReport: {
      total: row.importReport.total, imported: row.importReport.imported,
      skipped: row.importReport.skipped, duplicates: row.importReport.duplicates,
      skippedGroups: row.importReport.skippedGroups, skippedMembers: row.importReport.skippedMembers,
      issueCount: row.importReport.issueCount,
      issues: row.importReport.issues.map(item => ({
        kind: item.kind, index: item.index, code: item.code,
        ...(item.member === undefined ? {} : { member: item.member }),
      })),
    } } : {}),
  }));
  const nodes = data.nodes.map(row => ({
    source: row.source, revision: row.revision, id: row.id, name: row.name, protocol: row.protocol,
  }));
  const groups = data.groups.map(row => ({
    source: row.source, revision: row.revision, index: row.index,
    name: row.name, type: row.type,
    members: row.members.map(member => member.node !== undefined
      ? { node: member.node } : { group: member.group }),
  }));
  const exits = data.exits.map(row => ({
    id: row.id, name: row.name, source: row.source, revision: row.revision, node: row.node,
    generation: row.generation, port: row.port, host: '127.0.0.1', enabled: Boolean(row.enabled),
    needsReview: Boolean(row.needsReview), nodeName: row.nodeName,
    ...(row.subscriptionChange ? { subscriptionChange: {
      kind: row.subscriptionChange.kind, revision: row.subscriptionChange.revision,
      accounts: row.subscriptionChange.accounts, defaultProxy: row.subscriptionChange.defaultProxy,
      candidate: row.subscriptionChange.candidate && {
        source: row.subscriptionChange.candidate.source, revision: row.subscriptionChange.candidate.revision,
        node: row.subscriptionChange.candidate.node, name: row.subscriptionChange.candidate.name,
      },
    } } : {}),
  }));
  const statuses = runtime.status().map(row => ({
    exit: row.exit, generation: row.generation, state: row.state,
    last_error: /^[A-Z][A-Z0-9_]{0,63}$/.test(row.last_error ?? '') ? row.last_error : null,
    ingress: row.ingress === 'forwarding' ? 'forwarding' : 'rejecting',
  }));
  return { sources, nodes, groups, exits, runtime: statuses };
}
