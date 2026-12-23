import { buildCoreConfig, buildNodeTestConfig, buildNodeBatchTestConfig } from './core-config.mjs';
import { defaultLatencyURL, latencyURL } from './latency-policy.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { evaluateBindingChange, evaluateBindingRestore } from './binding-policy.mjs';
import {
  bindingIdentityDigest, bindingValue, decodeBindingRow, managedBindingValue, sealBindingPayload,
  validateBindingPayload,
} from './binding-records.mjs';
import { refreshScheduler } from './scheduler.mjs';
import { fetchSubscription } from './fetch.mjs';
import { parseSubscription, subscriptionErrorCodes } from './subscription.mjs';
import { readCatalogDetails, sealCatalog } from './catalog.mjs';
import { openDatabase } from './database.mjs';
import { refreshOwner, recoverRefreshes } from './refresh.mjs';
import { vault } from './vault.mjs';
import { supportedProtocols } from './connection.mjs';
import { defaultProxyRecord, readDefaultProxyRow } from './default-proxy-record.mjs';
import { subscriptionChange } from './subscription-changes.mjs';

function requireState(ok, code) { if (!ok) throw new Error(code); }
function label(value) {
  requireState(typeof value === 'string' && value.trim() && value.length <= 120 &&
    !/[\u0000-\u001f\u007f]|:\/\//.test(value), 'INVALID_NAME');
  return value.trim();
}
function sourceURL(value) {
  const url = typeof value === 'string' && value.length <= 8192 && URL.parse(value);
  requireState(url && url.protocol === 'https:' && !url.username && !url.password && !url.hash, 'INVALID_SOURCE');
  return url.href; // Fetching checks destinations again on every redirect.
}

// Accept normalized, backend-only records. P2 supplies canonical connection
// bytes. Labels do not participate in node identity. No raw profile is run.
function prepareCatalog(secrets, source, revision, items, groups, report) {
  requireState(Array.isArray(items) && items.length > 0 && items.length <= 5000, 'INVALID_CATALOG');
  const seen = new Set();
  let bytes = 0;
  const rows = [];
  for (const item of items) {
    const { name, protocol, connection } = item ?? {};
    requireState(supportedProtocols.includes(protocol) && typeof connection === 'string' &&
      connection.trim() && connection.length <= 65536, 'INVALID_NODE');
    bytes += Buffer.byteLength(connection);
    requireState(bytes <= 4 * 1024 * 1024, 'INVALID_CATALOG');
    const id = secrets.digest(JSON.stringify([source, protocol, connection]));
    requireState(!seen.has(id), 'DUPLICATE_NODE');
    seen.add(id);
    rows.push({ id, name: label(name), protocol, payload: secrets.seal(`node/${source}/${revision}/${id}`, connection) });
  }
  return { rows, ...sealCatalog(secrets, source, revision, rows, groups, report) };
}

export function openStore(directory, key, existing = false) {
  const secrets = vault(key);
  let db;
  const owner = refreshOwner(directory);
  try {
    db = openDatabase(directory, secrets, existing);
    db.transaction(() => recoverRefreshes(db, directory)).immediate();
  }
  catch (error) { db?.close(); secrets.destroy(); throw error; }
  const one = (sql, ...args) => db.query(sql).get(...args);
  const run = (sql, ...args) => db.query(sql).run(...args);
  const write = fn => db.transaction(fn).immediate();
  const downloads = new Map();
  let scheduler;
  function pending({ source, attempt }) {
    const row = one('SELECT attempt, status, owner FROM sources WHERE id=?', source);
    requireState(row?.status === 'fetching' && row.attempt === attempt && row.owner === owner.name, 'STALE_REFRESH');
  }
  function fail(ticket, code) {
    write(() => {
      pending(ticket);
      run(`UPDATE sources SET status='error', owner=NULL, scheduled_attempt=NULL, last_error=?,
        next_refresh_at=CASE WHEN refresh_interval_ms>0 THEN ?+refresh_interval_ms ELSE NULL END
        WHERE id=?`, code, Date.now(), ticket.source);
    });
  }
  function publish(ticket, prepare, title) {
    const { source, attempt: revision } = ticket;
    pending(ticket);
    let catalog;
    try {
      const { nodes, groups, report } = prepare();
      catalog = prepareCatalog(secrets, source, revision, nodes, groups, report);
    }
    catch (error) {
      const code = subscriptionErrorCodes.includes(error?.message) ? error.message : 'INVALID_CATALOG';
      fail(ticket, code);
      throw error;
    }
    try {
      return write(() => {
        pending(ticket);
        run('INSERT INTO revisions(source,revision,digest,metadata) VALUES (?,?,?,?)',
          source, revision, catalog.digest, catalog.metadata);
        const insert = db.query('INSERT INTO nodes VALUES (?,?,?,?,?,?)');
        for (const { id, name, protocol, payload } of catalog.rows) insert.run(source, revision, id, name, protocol, payload);
        const finished = Date.now();
        run(`UPDATE sources SET revision=?,status='ready',owner=NULL,scheduled_attempt=NULL,succeeded=?,last_error=NULL,
          next_refresh_at=CASE WHEN refresh_interval_ms>0 THEN ?+refresh_interval_ms ELSE NULL END
          WHERE id=?`, revision, finished, finished, source);
        if (title) run('UPDATE sources SET name=? WHERE id=? AND auto_name=1', label(title), source);
        return revision;
      });
    } catch (error) {
      if (error.message === 'STALE_REFRESH') throw error;
      // The failed transaction rolled back. Never mark a newer attempt failed.
      fail(ticket, 'STORAGE_FAILED');
      throw new Error('STORAGE_FAILED');
    }
  }
  function beginRow(source, includeURL, now = Date.now(), scheduled = false) {
    const row = one(`UPDATE sources SET attempt=attempt+1, attempted=?, status='fetching', owner=?, last_error=NULL,
      scheduled_attempt=CASE WHEN ? THEN attempt+1 ELSE NULL END,
      next_refresh_at=CASE WHEN refresh_interval_ms>0 THEN ?+refresh_interval_ms ELSE NULL END
      WHERE id=? RETURNING attempt,url`, now, owner.acquire(), Number(scheduled), now, source);
    requireState(row, 'UNKNOWN_SOURCE');
    return { ticket: Object.freeze({ source, attempt: row.attempt }),
      url: includeURL ? secrets.open(`url/${source}`, row.url) : undefined };
  }
  function begin(source, includeURL = false, expectedGeneration) {
    return write(() => {
      if (expectedGeneration !== undefined) {
        const current = one('SELECT generation FROM sources WHERE id=?', source);
        requireState(current, 'UNKNOWN_SOURCE');
        requireState(current.generation === expectedGeneration, 'STALE_SOURCE');
      }
      return beginRow(source, includeURL);
    });
  }
  function fetchOptions(options, fetcher) {
    requireState(options && typeof options === 'object' &&
      (options.timeoutMs === undefined || Number.isInteger(options.timeoutMs) && options.timeoutMs >= 1 && options.timeoutMs <= 60000) &&
      (options.generation === undefined || Number.isSafeInteger(options.generation) && options.generation >= 1) &&
      (options.signal === undefined || options.signal instanceof AbortSignal) && typeof fetcher === 'function', 'INVALID_FETCH_OPTIONS');
  }
  async function downloadRefresh({url, ticket}, options, fetcher, scheduled = false) {
    const { source } = ticket;
    downloads.get(source)?.abort();
    const job = new AbortController();
    job.scheduled = scheduled;
    downloads.set(source, job);
    const signal = options.signal ? AbortSignal.any([job.signal, options.signal]) : job.signal;
    let bytes;
    try {
      bytes = await fetcher(url, { timeoutMs: options.timeoutMs, signal, metadata: true });
    } catch (error) {
      if (!db) throw new Error('PROFILE_CLOSED');
      const known = ['FETCH_TIMEOUT', 'FETCH_CANCELLED', 'DESTINATION_BLOCKED', 'REDIRECT_BLOCKED',
        'REDIRECT_LIMIT', 'RESPONSE_TOO_LARGE', 'UNSUPPORTED_ENCODING', 'HTTP_FAILED'];
      const code = known.includes(error?.message) ? error.message : 'FETCH_FAILED';
      fail(ticket, code);
      throw new Error(code);
    } finally {
      if (downloads.get(source) === job) downloads.delete(source);
    }
    if (!db) throw new Error('PROFILE_CLOSED');
    const response = Buffer.isBuffer(bytes) || bytes instanceof Uint8Array || typeof bytes === 'string'
      ? { bytes } : bytes;
    return publish(ticket, () => parseSubscription(response?.bytes, { compatible: true }), response?.title);
  }
  function selection({ source, revision, node }) {
    const current = one('SELECT revision FROM sources WHERE id=?', source);
    requireState(current && current.revision === revision, 'STALE_CATALOG');
    requireState(one('SELECT 1 FROM nodes WHERE source=? AND revision=? AND id=?', source, revision, node), 'UNKNOWN_NODE');
  }
  function exit(id, generation) {
    const row = one('SELECT * FROM exits WHERE id=? AND retired=0', id);
    requireState(row && row.generation === generation, 'STALE_EXIT');
    return row;
  }
  function nodeMaterial(row) {
    const { source, revision, node } = row;
    const data = one('SELECT payload,protocol FROM nodes WHERE source=? AND revision=? AND id=?', source, revision, node);
    requireState(data, 'SNAPSHOT_UNAVAILABLE');
    const connection = secrets.open(`node/${source}/${revision}/${node}`, data.payload);
    requireState(secrets.digest(JSON.stringify([source, data.protocol, connection])) === node, 'SNAPSHOT_UNAVAILABLE');
    return { connection, protocol: data.protocol };
  }
  function material(row) {
    return { ...nodeMaterial(row), auth: secrets.open(`exit/${row.id}`, row.auth) };
  }
  function exitBindingValue(row) {
    requireState(row && !row.retired, 'UNKNOWN_EXIT');
    return managedBindingValue(row.port, secrets.open(`exit/${row.id}`, row.auth));
  }
  function defaultReference(id) {
    return one('SELECT 1 FROM default_proxy WHERE exit_id=? OR pending_exit_id=?', id, id);
  }
  function binding(id) {
    requireState(typeof id === 'string' && id, 'INVALID_BINDING_ID');
    const row = one('SELECT * FROM account_bindings WHERE id=?', id);
    requireState(row, 'UNKNOWN_BINDING');
    const decoded = decodeBindingRow(secrets, row);
    requireState(sameBindingValue(decoded.managedValue, exitBindingValue(
      one('SELECT * FROM exits WHERE id=?', row.exit_id),
    )), 'BINDING_DATA_INVALID');
    if (decoded.pending) {
      const expectedPendingValue = decoded.pending.operation === 'restore'
        ? decoded.originalValue
        : exitBindingValue(one('SELECT * FROM exits WHERE id=?', decoded.pending.exitId));
      requireState(sameBindingValue(decoded.pending.desiredValue, expectedPendingValue),
        'BINDING_DATA_INVALID');
    }
    return decoded;
  }
  function bindingAtGeneration(id, generation) {
    const row = binding(id);
    requireState(Number.isSafeInteger(generation) && generation >= 1 &&
      row.generation === generation, 'STALE_BINDING');
    return row;
  }
  function saveBinding(row, { generation, phase, needsReview = row.needsReview, payload,
    exitId = row.exitId, pendingExitId = payload.pending?.exitId ?? null }) {
    const validated = validateBindingPayload(payload);
    requireState(validated.exitId === exitId, 'INVALID_BINDING_DATA');
    requireState(pendingExitId === (validated.pending?.exitId ?? null), 'INVALID_BINDING_DATA');
    const nextGeneration = row.generation + 1;
    const result = run(`UPDATE account_bindings
      SET exit_id=?,pending_exit_id=?,generation=?,phase=?,needs_review=?,payload=?
      WHERE id=? AND generation=?`, exitId, pendingExitId, nextGeneration, phase,
    Number(needsReview), sealBindingPayload(secrets, row.id, validated), row.id, generation);
    requireState(Number(result.changes) === 1, 'STALE_BINDING');
    return nextGeneration;
  }
  function bindingPayload(row, changes = {}) {
    return {
      provider: row.provider,
      identityKind: row.identityKind,
      identityKey: row.identityKey,
      exitId: row.exitId,
      reviewedScope: row.reviewedScope,
      originalValue: row.originalValue,
      acceptedValue: row.acceptedValue,
      lastAppliedValue: row.lastAppliedValue,
      managedValue: row.managedValue,
      pending: row.pending,
      ...changes,
    };
  }
  function dataRecord(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) return false;
    return keys.every(key => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && 'value' in descriptor;
    });
  }
  function bindingObservation(value) {
    const keys = ['provider', 'identityKind', 'identityKey', 'identity', 'currentScope', 'currentValue'];
    if (!dataRecord(value, keys)) return null;
    const identityDescriptor = Object.getOwnPropertyDescriptor(value, 'identity');
    const identityValue = identityDescriptor.value;
    if (!dataRecord(identityValue, ['state', 'selectable'])) return null;
    const currentScope = Object.getOwnPropertyDescriptor(value, 'currentScope').value;
    if (typeof currentScope !== 'string' || !currentScope || currentScope.length > 256 ||
        /[\u0000-\u001f\u007f]/.test(currentScope)) return null;
    const currentValue = bindingValue(
      Object.getOwnPropertyDescriptor(value, 'currentValue').value,
      new Set(['proxy', 'inherit', 'unknown']),
    );
    if (!currentValue) return null;
    return {
      provider: Object.getOwnPropertyDescriptor(value, 'provider').value,
      identityKind: Object.getOwnPropertyDescriptor(value, 'identityKind').value,
      identityKey: Object.getOwnPropertyDescriptor(value, 'identityKey').value,
      identity: {
        state: Object.getOwnPropertyDescriptor(identityValue, 'state').value,
        selectable: Object.getOwnPropertyDescriptor(identityValue, 'selectable').value,
      },
      currentScope,
      currentValue,
    };
  }
  function observedBindingIdentity(observation) {
    try {
      return bindingIdentityDigest(secrets, {
        provider: observation.provider,
        identityKind: observation.identityKind,
        identityKey: observation.identityKey,
      });
    } catch { return null; }
  }
  function observationValue(observation) {
    return { currentValue: observation.currentValue, currentScope: observation.currentScope };
  }
  function sameBindingValue(left, right) {
    return left?.kind === right?.kind &&
      (left?.kind !== 'proxy' || left.value === right.value);
  }
  function bindingOutcome(status, reason, generation) {
    return Object.freeze({ status, reason, generation });
  }
  function identityOutcome(observation, row, generation) {
    const state = observation?.identity?.state;
    if (state === 'ambiguous' || state === 'unique' && observation.identity.selectable === false)
      return { phase: 'conflict', result: bindingOutcome('conflict', state === 'ambiguous'
        ? 'IDENTITY_AMBIGUOUS' : 'IDENTITY_NOT_SELECTABLE', generation) };
    if (state !== 'unique' || observation.identity.selectable !== true)
      return { phase: 'unknown', result: bindingOutcome('unknown', 'IDENTITY_UNKNOWN', generation) };
    if (observedBindingIdentity(observation) !== row.identityDigest)
      return { phase: 'conflict', result: bindingOutcome('conflict', 'IDENTITY_CHANGED', generation) };
    return null;
  }
  function stageBinding(id, generation, observation, targetExitId, expectedScope, operation) {
    return write(() => {
      const row = bindingAtGeneration(id, generation);
      if (row.needsReview) return bindingOutcome('unknown', 'REVIEW_REQUIRED', row.generation);
      if (!['draft', 'configObserved', 'restored'].includes(row.phase))
        return bindingOutcome(row.phase === 'conflict' ? 'conflict' : 'unknown',
          row.phase === 'conflict' ? 'BINDING_CONFLICT' : 'OPERATION_UNRESOLVED', row.generation);
      const observed = bindingObservation(observation);
      if (!observed) return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
      const identityFailure = identityOutcome(observed, row, row.generation);
      if (identityFailure) {
        if (identityFailure.phase !== 'conflict') return identityFailure.result;
        const nextGeneration = saveBinding(row, {
          generation: row.generation,
          phase: 'conflict',
          needsReview: true,
          payload: bindingPayload(row),
        });
        return bindingOutcome('conflict', identityFailure.result.reason, nextGeneration);
      }

      const values = observationValue(observed);
      const pendingExitId = operation === 'restore' ? row.exitId : targetExitId;
      const targetExit = one('SELECT * FROM exits WHERE id=? AND retired=0', pendingExitId);
      if (!targetExit) return bindingOutcome('conflict', 'EXIT_TARGET_UNAVAILABLE', row.generation);
      const target = operation === 'restore'
        ? bindingValue(row.originalValue, new Set(['proxy', 'inherit']))
        : exitBindingValue(targetExit);
      if (!target) return bindingOutcome('unknown', 'DESIRED_VALUE_UNKNOWN', row.generation);
      const decision = operation === 'restore'
        ? evaluateBindingRestore({
          identity: observed.identity,
          reviewedScope: row.reviewedScope,
          currentScope: values.currentScope,
          currentValue: values.currentValue,
          originalValue: row.originalValue,
          expectedValue: row.acceptedValue,
          lastAppliedValue: row.lastAppliedValue,
        })
        : evaluateBindingChange({
          identity: observed.identity,
          reviewedScope: row.reviewedScope,
          currentScope: values.currentScope,
          currentValue: values.currentValue,
          originalValue: row.originalValue,
          expectedValue: row.acceptedValue,
          lastAppliedValue: row.lastAppliedValue,
          desiredValue: target,
        });
      if (decision.status === 'conflict') {
        const nextGeneration = saveBinding(row, {
          generation: row.generation,
          phase: 'conflict',
          needsReview: true,
          payload: bindingPayload(row),
        });
        return bindingOutcome('conflict', decision.reason, nextGeneration);
      }
      if (decision.status === 'already_matches' && operation === 'restore') {
        const nextGeneration = saveBinding(row, {
          generation: row.generation,
          phase: 'restored',
          payload: bindingPayload(row, {
            reviewedScope: values.currentScope,
            acceptedValue: row.originalValue,
            pending: null,
          }),
        });
        return bindingOutcome('confirmed', 'ALREADY_RESTORED', nextGeneration);
      }
      if (decision.status !== 'proposed') return decision;
      if (typeof expectedScope !== 'string' || !expectedScope ||
          expectedScope === values.currentScope || expectedScope.length > 256 ||
          /[\u0000-\u001f\u007f]/.test(expectedScope))
        return bindingOutcome('unknown', 'EXPECTED_SCOPE_UNKNOWN', row.generation);

      // Magpie saves an entire account proxy map. Elect at most one pending
      // writer for this provider in the same profile, across SQLite handles.
      // An unresolved earlier result must be read back before another account
      // can submit a map based on an older provider snapshot.
      for (const peer of db.query(`SELECT id FROM account_bindings
          WHERE id<>? AND pending_exit_id IS NOT NULL`).all(id)) {
        if (binding(peer.id).provider === row.provider)
          return bindingOutcome('unknown', 'PROVIDER_OPERATION_UNRESOLVED', row.generation);
      }
      const pending = {
        operation,
        operationId: randomUUID(),
        exitId: pendingExitId,
        beforeScope: values.currentScope,
        beforeValue: values.currentValue,
        expectedScope,
        desiredValue: target,
      };
      const nextPayload = bindingPayload(row, { pending });
      const nextGeneration = saveBinding(row, {
        generation: row.generation,
        phase: 'applying',
        pendingExitId,
        payload: nextPayload,
      });
      return Object.freeze({
        status: 'applying',
        reason: operation === 'restore' ? 'RESTORE_STAGED' : 'CHANGE_STAGED',
        operationId: pending.operationId,
        generation: nextGeneration,
        decision,
      });
    });
  }
  return {
    hasBindings() { return Boolean(one('SELECT 1 FROM account_bindings LIMIT 1')); },
    // Only confirmed account bindings participate in startup recovery. Draft,
    // pending and conflict records must never cause a proxy to start by
    // themselves. The enabled flag remains the durable start intent.
    activeBindingExits() {
      return db.transaction(() => {
        const rows = db.query("SELECT id FROM account_bindings WHERE phase='configObserved' AND needs_review=0").all();
        const exits = new Map();
        for (const row of rows) {
          const record = binding(row.id);
          if (record.pending || !sameBindingValue(record.acceptedValue, record.managedValue)) continue;
          const exitRow = one('SELECT id,generation,enabled,retired FROM exits WHERE id=?', record.exitId);
          if (exitRow?.enabled && !exitRow.retired)
            exits.set(exitRow.id, { id: exitRow.id, generation: exitRow.generation });
        }
        return [...exits.values()];
      })();
    },
    readDefaultProxy() { return readDefaultProxyRow(secrets, one('SELECT * FROM default_proxy WHERE id=1')); },
    defaultProxyGeneration() { return one('SELECT value FROM default_proxy_epoch WHERE id=1').value; },
    writeDefaultProxy(generation, value) {
      return write(() => {
        requireState(one('SELECT value FROM default_proxy_epoch WHERE id=1').value === generation,
          'STALE_DEFAULT_PROXY');
        defaultProxyRecord(value);
        const checkExit = (id, expected) => {
          const row = one('SELECT * FROM exits WHERE id=? AND retired=0', id);
          requireState(row && exitBindingValue(row).value === expected, 'DEFAULT_PROXY_DATA_INVALID');
        };
        checkExit(value.exitId, value.managed);
        if (value.pendingExitId) checkExit(value.pendingExitId, value.desired);
        const next = generation + 1;
        run(`INSERT OR REPLACE INTO default_proxy VALUES (1,?,?,?,?,?)`, next, value.exitId,
          value.pendingExitId, Number(value.needsReview), secrets.seal(`default-proxy/${next}`, JSON.stringify(value)));
        run('UPDATE default_proxy_epoch SET value=? WHERE id=1', next);
        return next;
      });
    },
    clearDefaultProxy(generation) {
      write(() => {
        requireState(run('DELETE FROM default_proxy WHERE id=1 AND generation=?', generation).changes === 1,
          'STALE_DEFAULT_PROXY');
        run('UPDATE default_proxy_epoch SET value=? WHERE id=1', generation + 1);
      });
    },
    createBinding({ provider, identityKind, identityKey, exitId, reviewedScope, originalValue } = {}) {
      const identity = { provider, identityKind, identityKey };
      const identityDigest = bindingIdentityDigest(secrets, identity);
      const id = randomUUID();
      const original = bindingValue(originalValue, new Set(['proxy', 'inherit']));
      requireState(original, 'ORIGINAL_VALUE_UNKNOWN');
      write(() => {
        const target = one('SELECT * FROM exits WHERE id=? AND retired=0', exitId);
        requireState(target, 'UNKNOWN_EXIT');
        requireState(!one('SELECT 1 FROM account_bindings WHERE identity_digest=?', identityDigest),
          'BINDING_EXISTS');
        const payload = validateBindingPayload({
          ...identity,
          exitId,
          reviewedScope,
          originalValue: original,
          acceptedValue: original,
          lastAppliedValue: { kind: 'untracked' },
          managedValue: exitBindingValue(target),
          pending: null,
        });
        run(`INSERT INTO account_bindings
          (id,identity_digest,exit_id,pending_exit_id,generation,phase,needs_review,payload)
          VALUES (?,?,?,NULL,1,'draft',0,?)`,
        id, identityDigest, exitId, sealBindingPayload(secrets, id, payload));
      });
      return Object.freeze({ id, generation: 1, phase: 'draft' });
    },
    getBinding(id) {
      return db.transaction(() => Object.freeze(binding(id)))();
    },
    findBinding({ provider, identityKind, identityKey } = {}) {
      const identityDigest = bindingIdentityDigest(secrets, { provider, identityKind, identityKey });
      return db.transaction(() => {
        const row = one('SELECT * FROM account_bindings WHERE identity_digest=?', identityDigest);
        return row ? Object.freeze(binding(row.id)) : null;
      })();
    },
    stageBindingChange(id, generation, observation, targetExitId, expectedScope) {
      return stageBinding(id, generation, observation, targetExitId, expectedScope, 'change');
    },
    stageBindingRestore(id, generation, observation, expectedScope) {
      return stageBinding(id, generation, observation, null, expectedScope, 'restore');
    },
    resolveBindingOperation(id, generation, observation) {
      return write(() => {
        const row = bindingAtGeneration(id, generation);
        requireState(['applying', 'unknown', 'conflict'].includes(row.phase) && row.pending,
          'NO_PENDING_BINDING_OPERATION');
        const observed = bindingObservation(observation);
        if (!observed) {
          const nextGeneration = saveBinding(row, {
            generation: row.generation,
            phase: 'unknown',
            payload: bindingPayload(row),
          });
          return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', nextGeneration);
        }
        const identityFailure = identityOutcome(observed, row, row.generation);
        if (identityFailure) {
          const nextGeneration = saveBinding(row, {
            generation: row.generation,
            phase: identityFailure.phase,
            needsReview: identityFailure.phase === 'conflict' || row.needsReview,
            payload: bindingPayload(row),
          });
          return bindingOutcome(identityFailure.result.status, identityFailure.result.reason, nextGeneration);
        }
        const values = observationValue(observed);
        if (values.currentValue.kind === 'unknown') {
          const nextGeneration = saveBinding(row, {
            generation: row.generation,
            phase: 'unknown',
            payload: bindingPayload(row),
          });
          return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', nextGeneration);
        }
        const pending = row.pending;
        if (values.currentScope === pending.expectedScope &&
            sameBindingValue(values.currentValue, pending.desiredValue)) {
          const phase = pending.operation === 'restore' ? 'restored' : 'configObserved';
          const nextGeneration = saveBinding(row, {
            generation: row.generation,
            phase,
            needsReview: false,
            exitId: pending.operation === 'change' ? pending.exitId : row.exitId,
            pendingExitId: null,
            payload: bindingPayload(row, {
              ...(pending.operation === 'change'
                ? { exitId: pending.exitId, managedValue: pending.desiredValue } : {}),
              reviewedScope: values.currentScope,
              acceptedValue: pending.desiredValue,
              lastAppliedValue: pending.desiredValue,
              pending: null,
            }),
          });
          return bindingOutcome('confirmed', 'CONFIG_OBSERVED', nextGeneration);
        }
        const unchanged = values.currentScope === pending.beforeScope &&
          sameBindingValue(values.currentValue, pending.beforeValue);
        const phase = unchanged ? 'unknown' : 'conflict';
        const nextGeneration = saveBinding(row, {
          generation: row.generation,
          phase,
          needsReview: phase === 'conflict' || row.needsReview,
          payload: bindingPayload(row),
        });
        return bindingOutcome(phase, unchanged ? 'OUTCOME_UNCONFIRMED' : 'READBACK_CONFLICT', nextGeneration);
      });
    },
    reviewBinding(id, generation, observation) {
      return write(() => {
        const row = bindingAtGeneration(id, generation);
        requireState(row.needsReview, 'BINDING_REVIEW_NOT_REQUIRED');
        requireState(['draft', 'configObserved', 'restored'].includes(row.phase) && !row.pending,
          'BINDING_REVIEW_BLOCKED');
        const observed = bindingObservation(observation);
        if (!observed) return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
        const identityFailure = identityOutcome(observed, row, row.generation);
        if (identityFailure) return identityFailure.result;
        const values = observationValue(observed);
        if (values.currentValue.kind === 'unknown')
          return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
        if (values.currentScope !== row.reviewedScope ||
            !sameBindingValue(values.currentValue, row.acceptedValue)) {
          const nextGeneration = saveBinding(row, {
            generation: row.generation,
            phase: 'conflict',
            needsReview: true,
            payload: bindingPayload(row),
          });
          return bindingOutcome('conflict', 'READBACK_CONFLICT', nextGeneration);
        }
        const nextGeneration = saveBinding(row, {
          generation: row.generation,
          phase: row.phase,
          needsReview: false,
          payload: bindingPayload(row),
        });
        return bindingOutcome('confirmed', 'REVIEW_CONFIRMED', nextGeneration);
      });
    },
    adoptBindingObservation(id, generation, observation) {
      return write(() => {
        const row = bindingAtGeneration(id, generation);
        requireState(row.phase === 'conflict' && row.needsReview && !row.pending,
          'BINDING_ADOPTION_BLOCKED');
        const observed = bindingObservation(observation);
        if (!observed) return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
        const identityFailure = identityOutcome(observed, row, row.generation);
        if (identityFailure) return identityFailure.result;
        const values = observationValue(observed);
        if (values.currentValue.kind === 'unknown')
          return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
        const nextGeneration = saveBinding(row, {
          generation: row.generation,
          phase: 'configObserved',
          needsReview: false,
          payload: bindingPayload(row, {
            reviewedScope: values.currentScope,
            acceptedValue: values.currentValue,
          }),
        });
        return bindingOutcome('confirmed', 'CURRENT_STATE_ACCEPTED', nextGeneration);
      });
    },
    releaseBinding(id, generation, observation) {
      return write(() => {
        const row = bindingAtGeneration(id, generation);
        requireState(!row.needsReview && !row.pending &&
          ['draft', 'configObserved', 'restored'].includes(row.phase),
        'BINDING_RELEASE_BLOCKED');
        const observed = bindingObservation(observation);
        if (!observed) return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
        const identityFailure = identityOutcome(observed, row, row.generation);
        if (identityFailure) return identityFailure.result;
        const values = observationValue(observed);
        if (values.currentValue.kind === 'unknown')
          return bindingOutcome('unknown', 'OBSERVATION_UNKNOWN', row.generation);
        if (values.currentScope !== row.reviewedScope ||
            !sameBindingValue(values.currentValue, row.acceptedValue)) {
          const nextGeneration = saveBinding(row, {
            generation: row.generation,
            phase: 'conflict',
            needsReview: true,
            payload: bindingPayload(row),
          });
          return bindingOutcome('conflict', 'READBACK_CONFLICT', nextGeneration);
        }
        if (row.managedValue.kind === 'proxy' &&
            sameBindingValue(values.currentValue, row.managedValue))
          return bindingOutcome('conflict', 'EXIT_STILL_REFERENCED', row.generation);
        const result = run('DELETE FROM account_bindings WHERE id=? AND generation=?',
          row.id, generation);
        requireState(Number(result.changes) === 1, 'STALE_BINDING');
        return bindingOutcome('released', 'BINDING_RELEASED', generation);
      });
    },
    close() {
      if (!db) return;
      void scheduler?.stop();
      for (const job of downloads.values()) job.abort();
      downloads.clear();
      try { owner.close(); } finally { db.close(); db = null; secrets.destroy(); }
    },
    recoverRefreshes() { return write(() => recoverRefreshes(db, directory)); },
    pruneHistory() {
      return write(() => {
        run('INSERT INTO retired_ports SELECT port FROM exits WHERE retired=1');
        run(`DELETE FROM exits WHERE retired=1 AND NOT EXISTS
          (SELECT 1 FROM account_bindings b
           WHERE b.exit_id=exits.id OR b.pending_exit_id=exits.id)`);
        const unused = `SELECT r.source,r.revision FROM revisions r JOIN sources s ON s.id=r.source
          WHERE r.revision<>s.revision AND NOT EXISTS
          (SELECT 1 FROM exits e WHERE e.source=r.source AND e.revision=r.revision)`;
        run(`DELETE FROM nodes WHERE (source,revision) IN (${unused})`);
        return run(`DELETE FROM revisions WHERE (source,revision) IN (${unused})`).changes;
      });
    },
    addSource(name, url) {
      const id = randomUUID();
      const normalized = sourceURL(url), automatic = name === '';
      run('INSERT INTO sources(id,name,url,auto_name) VALUES (?,?,?,?)', id,
        automatic ? new URL(normalized).hostname : label(name), secrets.seal(`url/${id}`, normalized), Number(automatic));
      return id;
    },
    updateSource(id, generation, name, url) {
      const next = sourceURL(url);
      const changed = write(() => {
        const row = one('SELECT url, generation, name FROM sources WHERE id=?', id);
        requireState(row && row.generation === generation, 'STALE_SOURCE');
        const changed = secrets.open(`url/${id}`, row.url) !== next;
        const automatic = name === '', nextName = automatic ? changed ? new URL(next).hostname : row.name : label(name);
        // A changed URL invalidates outstanding tickets but never replaces a frozen snapshot.
        if (changed) {
          run(`UPDATE sources SET name=?,auto_name=?,url=?,generation=generation+1,attempt=attempt+1,revision=0,status='idle',owner=NULL,
            attempted=NULL,succeeded=NULL,last_error=NULL,scheduled_attempt=NULL,
            next_refresh_at=CASE WHEN refresh_interval_ms>0 THEN ?+refresh_interval_ms ELSE NULL END
            WHERE id=?`, nextName, Number(automatic), secrets.seal(`url/${id}`, next), Date.now(), id);
        } else run('UPDATE sources SET name=?,auto_name=?,generation=generation+1 WHERE id=?', nextName, Number(automatic), id);
        return changed;
      });
      if (changed) downloads.get(id)?.abort();
    },
    removeSource(id, generation) {
      write(() => {
        const current = one('SELECT generation FROM sources WHERE id=?', id);
        requireState(current && current.generation === generation, 'STALE_SOURCE');
        requireState(!one(`SELECT 1 FROM account_bindings b JOIN exits e
          ON e.id=b.exit_id OR e.id=b.pending_exit_id WHERE e.source=?`, id), 'SOURCE_IN_USE');
        requireState(!one('SELECT 1 FROM exits WHERE source=? AND retired=0', id), 'SOURCE_IN_USE');
        // Retired rows still reserve ports. Detach port reservations before
        // deleting the source and its encrypted historical revisions.
        run('INSERT INTO retired_ports SELECT port FROM exits WHERE source=? AND retired=1', id);
        run('DELETE FROM exits WHERE source=? AND retired=1', id);
        run('DELETE FROM nodes WHERE source=?', id);
        run('DELETE FROM revisions WHERE source=?', id);
        run('DELETE FROM sources WHERE id=?', id);
      });
      downloads.get(id)?.abort();
    },
    sourceURL(id) {
      const row = one('SELECT url FROM sources WHERE id=?', id);
      requireState(row, 'UNKNOWN_SOURCE');
      return secrets.open(`url/${id}`, row.url);
    },
    beginRefresh(source, expectedGeneration) {
      requireState(expectedGeneration === undefined ||
        Number.isSafeInteger(expectedGeneration) && expectedGeneration >= 1, 'INVALID_FETCH_OPTIONS');
      return begin(source, false, expectedGeneration).ticket;
    },
    failRefresh(ticket) { fail(ticket, 'FETCH_FAILED'); },
    async refreshSource(source, options = {}, fetcher = fetchSubscription) {
      fetchOptions(options, fetcher);
      requireState(Number.isSafeInteger(options.generation) && options.generation >= 1, 'INVALID_FETCH_OPTIONS');
      return downloadRefresh(begin(source, true, options.generation), options, fetcher);
    },
    configureRefresh(source, generation, intervalMs) {
      requireState(Number.isInteger(intervalMs) && (intervalMs === 0 || intervalMs >= 60000 && intervalMs <= 604800000), 'INVALID_REFRESH_INTERVAL');
      write(() => {
        const row = one('SELECT generation,attempt,scheduled_attempt,status,revision FROM sources WHERE id=?', source);
        requireState(row && row.generation === generation, 'STALE_SOURCE');
        // Changing a plan invalidates its running ticket across every process.
        // A manual request is independent and may finish under the new plan.
        if (row.status === 'fetching' && row.scheduled_attempt === row.attempt)
          run(`UPDATE sources SET attempt=attempt+1,scheduled_attempt=NULL,owner=NULL,last_error=NULL,
            status=CASE WHEN revision>0 THEN 'ready' ELSE 'idle' END WHERE id=?`, source);
        run(`UPDATE sources SET generation=generation+1,refresh_interval_ms=?,next_refresh_at=? WHERE id=?`,
          intervalMs, intervalMs ? Date.now() + intervalMs : null, source);
      });
      if (downloads.get(source)?.scheduled) downloads.get(source).abort();
    },
    startScheduler({pollMs = 1000, timeoutMs = 15000} = {}, fetcher = fetchSubscription) {
      requireState(db, 'PROFILE_CLOSED');
      requireState(!scheduler || !scheduler.status.running && !scheduler.status.busy, 'SCHEDULER_RUNNING');
      fetchOptions({timeoutMs}, fetcher);
      scheduler = refreshScheduler(async signal => {
        if (signal.aborted || !db) return false;
        const started = write(() => {
          recoverRefreshes(db, directory);
          const now = Date.now();
          const due = one(`SELECT id FROM sources WHERE refresh_interval_ms>0 AND next_refresh_at<=?
            AND status<>'fetching' ORDER BY next_refresh_at,rowid LIMIT 1`, now);
          return due ? beginRow(due.id, true, now, true) : null;
        });
        if (!started) return false;
        try { await downloadRefresh(started, {timeoutMs, signal}, fetcher, true); }
        catch (error) {
          // Refresh errors have already been stored or superseded. Unexpected
          // failures stop this batch and surface only a fixed scheduler code.
          const handled = ['STALE_REFRESH','PROFILE_CLOSED','FETCH_FAILED','FETCH_TIMEOUT','FETCH_CANCELLED',
            'DESTINATION_BLOCKED','REDIRECT_BLOCKED','REDIRECT_LIMIT','RESPONSE_TOO_LARGE','UNSUPPORTED_ENCODING',
            'HTTP_FAILED','STORAGE_FAILED'];
          const row = db && one('SELECT status,attempt FROM sources WHERE id=?', started.ticket.source);
          if (!handled.includes(error.message) && row?.status === 'fetching' && row.attempt === started.ticket.attempt) throw error;
        }
        return true;
      }, {pollMs});
      return scheduler;
    },
    // P1 normalized-record fixtures and untrusted subscription bytes share
    // the same ticket checks, atomic publication and rollback path.
    publish(ticket, items) { return publish(ticket, () => ({ nodes: items })); },
    publishSubscription(ticket, input) { return publish(ticket, () => parseSubscription(input, { compatible: true })); },
    createExit(name, selected, port) {
      return write(() => {
        selection(selected);
        requireState(Number.isInteger(port) && port >= 1024 && port <= 65535, 'INVALID_PORT');
        requireState(!one('SELECT 1 FROM exits WHERE port=? UNION ALL SELECT 1 FROM retired_ports WHERE port=?', port, port), 'PORT_RESERVED');
        const id = randomUUID();
        const auth = secrets.seal(`exit/${id}`, randomBytes(32).toString('base64url'));
        run('INSERT INTO exits(id,name,source,revision,node,port,auth) VALUES (?,?,?,?,?,?,?)',
          id, label(name), selected.source, selected.revision, selected.node, port, auth);
        return id;
      });
    },
    replaceSnapshot(id, generation, selected) {
      write(() => {
        const row = exit(id, generation);
        requireState(!row.enabled, 'STOP_REQUIRED');
        selection(selected);
        run('UPDATE exits SET source=?,revision=?,node=?,generation=generation+1 WHERE id=?',
          selected.source, selected.revision, selected.node, id);
      });
    },
    switchSnapshot(id, generation, selected) {
      return write(() => {
        const row = exit(id, generation);
        requireState(Boolean(row.enabled), 'EXIT_DISABLED');
        selection(selected);
        const next = generation + 1;
        run('UPDATE exits SET source=?,revision=?,node=?,generation=? WHERE id=?',
          selected.source, selected.revision, selected.node, next, id);
        return next;
      });
    },
    setEnabled(id, generation, enabled) {
      write(() => {
        const row = exit(id, generation);
        requireState(typeof enabled === 'boolean', 'INVALID_STATE');
        if (!enabled) requireState(!defaultReference(id), 'DEFAULT_PROXY_IN_USE');
        if (Boolean(row.enabled) === enabled) return;
        if (enabled) requireState(one('SELECT count(*) AS n FROM exits WHERE enabled=1').n < 5, 'EXIT_LIMIT');
        run('UPDATE exits SET enabled=?,generation=generation+1 WHERE id=?', Number(enabled), id);
      });
    },
    // For local, unbound exits only. No account-facing delete route in P1.
    retireUnbound(id, generation) {
      write(() => {
        requireState(!defaultReference(id), 'DEFAULT_PROXY_IN_USE');
        requireState(!exit(id, generation).enabled, 'STOP_REQUIRED');
        requireState(!one('SELECT 1 FROM account_bindings WHERE exit_id=? OR pending_exit_id=?', id, id),
          'EXIT_BOUND');
        run("UPDATE exits SET retired=1,auth='',generation=generation+1 WHERE id=?", id);
      });
    },
    // Private backend material. Never expose to the page or log the result.
    material(id, generation) {
      return db.transaction(() => material(exit(id, generation)))();
    },
    // One backend-owned credential per profile. SQLite's immediate write
    // transaction elects the first initializer across handles and processes.
    // Page options are deliberately not an authority for this identity.
    controlToken() {
      return write(() => {
        const current = one('SELECT token FROM control_identity WHERE id=1');
        if (current) {
          const token = secrets.open('control/identity/v1', current.token);
          requireState(/^[A-Za-z0-9_-]{43}$/.test(token), 'CONTROL_IDENTITY_INVALID');
          return token;
        }
        const token = randomBytes(32).toString('base64url');
        run('INSERT INTO control_identity(id,token) VALUES (1,?)',
          secrets.seal('control/identity/v1', token));
        return token;
      });
    },
    // A read-only test never creates an exit or changes account configuration.
    nodeTestURL(selected, group) {
      return db.transaction(() => {
        selection(selected);
        if (group === undefined) return defaultLatencyURL;
        requireState(Number.isInteger(group) && group >= 0 && group < 256, 'INVALID_OPERATION');
        const row = one('SELECT * FROM revisions WHERE source=? AND revision=?', selected.source, selected.revision);
        const rows = db.query('SELECT * FROM nodes WHERE source=? AND revision=? ORDER BY rowid').all(selected.source, selected.revision);
        const { groups } = readCatalogDetails(secrets, row, rows);
        const target = groups[group];
        requireState(target, 'UNKNOWN_GROUP');
        const visited = new Set();
        const contains = index => {
          if (visited.has(index)) return false;
          visited.add(index);
          return groups[index]?.members.some(ref => ref.node === selected.node ||
            ref.group !== undefined && contains(ref.group));
        };
        requireState(contains(group), 'UNKNOWN_NODE');
        return latencyURL(target.testURL);
      })();
    },
    prepareNodeTestConfig(selected, { port, auth, controllerPort, controllerSecret } = {}) {
      return db.transaction(() => {
        selection(selected);
        requireState(!one('SELECT 1 FROM exits WHERE port=? UNION ALL SELECT 1 FROM retired_ports WHERE port=?', port, port), 'PORT_RESERVED');
        const { protocol, connection } = nodeMaterial(selected);
        return controllerPort === undefined ? buildCoreConfig(protocol, connection, { port, auth }) :
          buildNodeTestConfig(protocol, connection, { port, auth, controllerPort, controllerSecret });
      })();
    },
    prepareNodeTestBatchConfig(selections, { group, ...options } = {}) {
      return db.transaction(() => {
        requireState(Array.isArray(selections) && selections.length > 0 && selections.length <= 5000, 'INVALID_OPERATION');
        const first = selections[0];
        requireState(selections.every(row => row.source === first.source && row.revision === first.revision) &&
          new Set(selections.map(row => row.node)).size === selections.length, 'INVALID_OPERATION');
        selection(first);
        requireState(!one('SELECT 1 FROM exits WHERE port=? UNION ALL SELECT 1 FROM retired_ports WHERE port=?',
          options.port, options.port), 'PORT_RESERVED');
        const rows = db.query('SELECT * FROM nodes WHERE source=? AND revision=? ORDER BY rowid').all(first.source, first.revision);
        const nodes = new Set(rows.map(row => row.id));
        let url = defaultLatencyURL, allowed = nodes;
        if (group !== undefined) {
          requireState(Number.isInteger(group) && group >= 0 && group < 256, 'INVALID_OPERATION');
          const revision = one('SELECT * FROM revisions WHERE source=? AND revision=?', first.source, first.revision);
          const { groups } = readCatalogDetails(secrets, revision, rows);
          requireState(groups[group], 'UNKNOWN_GROUP');
          url = latencyURL(groups[group].testURL);
          allowed = new Set();
          const visited = new Set(), collect = index => {
            if (visited.has(index)) return;
            visited.add(index);
            for (const member of groups[index].members) {
              if (member.node !== undefined) allowed.add(member.node);
              else collect(member.group);
            }
          };
          collect(group);
        }
        const targets = selections.map((row, index) => {
          requireState(nodes.has(row.node) && allowed.has(row.node), 'UNKNOWN_NODE');
          return Object.freeze({ selected: Object.freeze({ ...row }), tag: `probe-${index}`, url });
        });
        const plan = buildNodeBatchTestConfig(selections.map(nodeMaterial), options);
        return Object.freeze({ plan, targets: Object.freeze(targets) });
      })();
    },
    prepareCoreConfig(id, generation, { port, auth } = {}) {
      return db.transaction(() => {
        const row = exit(id, generation);
        requireState(Number.isInteger(port) && port >= 1024 && port <= 65535, 'INVALID_INTERNAL_PORT');
        requireState(!one('SELECT 1 FROM exits WHERE port=? UNION ALL SELECT 1 FROM retired_ports WHERE port=?', port, port), 'PORT_RESERVED');
        const { protocol, connection, auth: exitAuth } = material(row);
        requireState(auth !== exitAuth, 'INTERNAL_AUTH_REUSE');
        return Object.freeze({ exit: id, generation, snapshot: row.node,
          proxyAuth: exitAuth, plan: buildCoreConfig(protocol, connection, {port, auth}) });
      })();
    },
    prepareCoreConfigForSelection(id, generation, { port, auth } = {}, selected) {
      return db.transaction(() => {
        const row = exit(id, generation);
        requireState(Number.isInteger(port) && port >= 1024 && port <= 65535, 'INVALID_INTERNAL_PORT');
        requireState(!one('SELECT 1 FROM exits WHERE port=? UNION ALL SELECT 1 FROM retired_ports WHERE port=?', port, port), 'PORT_RESERVED');
        selection(selected);
        const { protocol, connection, auth: exitAuth } = material({ ...row, ...selected });
        requireState(auth !== exitAuth, 'INTERNAL_AUTH_REUSE');
        return Object.freeze({ exit: id, generation, snapshot: selected.node,
          proxyAuth: exitAuth, plan: buildCoreConfig(protocol, connection, {port, auth}) });
      })();
    },
    view() {
      return db.transaction(() => {
        const nodes = db.query(`SELECT n.source,n.revision,n.id,n.name,n.protocol FROM nodes n JOIN sources s
          ON s.id=n.source AND s.revision=n.revision ORDER BY n.rowid`).all();
        const bySource = new Map();
        for (const node of nodes) {
          if (!bySource.has(node.source)) bySource.set(node.source, []);
          bySource.get(node.source).push(node);
        }
        const reports = new Map(), groups = db.query(`SELECT r.* FROM revisions r JOIN sources s
          ON s.id=r.source AND s.revision=r.revision ORDER BY r.rowid`).all()
          .flatMap(row => {
            const catalog = readCatalogDetails(secrets, row, bySource.get(row.source) ?? []);
            if (catalog.report) reports.set(row.source, catalog.report);
            return catalog.groups;
          });
        return {
          sources: db.query('SELECT id,name,auto_name,status,generation,attempt,revision,last_error,attempted,succeeded,refresh_interval_ms,next_refresh_at FROM sources ORDER BY rowid').all()
            .map(row => reports.has(row.id) ? { ...row, importReport: reports.get(row.id) } : row),
          nodes, groups,
          exits: db.query(`SELECT e.id,e.name,e.source,e.revision,e.node,e.generation,e.port,e.enabled,n.name AS nodeName,
            s.revision AS latestRevision,
            NOT EXISTS(SELECT 1 FROM nodes cur WHERE cur.source=e.source AND cur.revision=s.revision AND cur.id=e.node) AS needsReview
            FROM exits e JOIN sources s ON s.id=e.source JOIN nodes n ON n.source=e.source AND n.revision=e.revision AND n.id=e.node
            WHERE e.retired=0 ORDER BY e.rowid`).all().map(({ latestRevision, ...row }) => {
              const change = subscriptionChange(row, latestRevision, bySource.get(row.source) ?? []);
              return { ...row, host: '127.0.0.1', enabled: !!row.enabled, needsReview: !!row.needsReview,
                ...(change ? { subscriptionChange: { ...change,
                  accounts: one(`SELECT count(*) AS n FROM account_bindings WHERE
                    (exit_id=? AND phase NOT IN ('draft','restored')) OR pending_exit_id=?`, row.id, row.id).n,
                  defaultProxy: Boolean(defaultReference(row.id)),
                } } : {}),
              };
            }),
        };
      })();
    },
  };
}
