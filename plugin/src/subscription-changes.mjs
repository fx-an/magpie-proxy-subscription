// Public metadata only. Node IDs bind canonical connection bytes. A same-name
// match is a candidate for explicit review, never proof of node identity.
export function subscriptionChange(exit, latestRevision, latestNodes) {
  if (exit.revision === latestRevision) return null;
  if (!latestRevision) return { kind: 'pending', revision: 0, candidate: null };
  latestNodes = latestNodes.filter(node => node.source === exit.source && node.revision === latestRevision);
  const selected = node => ({ source: node.source, revision: node.revision, node: node.id, name: node.name });
  const exact = latestNodes.find(node => node.id === exit.node);
  if (exact) return exact.name === exit.nodeName ? null
    : { kind: 'renamed', revision: latestRevision, candidate: selected(exact) };
  const named = latestNodes.filter(node => node.name === exit.nodeName);
  return {
    kind: named.length === 1 ? 'changed' : named.length ? 'ambiguous' : 'removed',
    revision: latestRevision, candidate: named.length === 1 ? selected(named[0]) : null,
  };
}
