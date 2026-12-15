import { randomBytes, randomUUID } from 'node:crypto';
import { fetchSubscription } from './fetch.mjs';
import { parseSubscription } from './subscription.mjs';
import { readCatalog, sealCatalog } from './catalog.mjs';
import { openDatabase } from './database.mjs';
import { refreshOwner, recoverRefreshes } from './refresh.mjs';
import { vault } from './vault.mjs';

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
function prepareCatalog(secrets, source, revision, items, groups) {
  requireState(Array.isArray(items) && items.length > 0 && items.length <= 5000, 'INVALID_CATALOG');
  const seen = new Set();
  let bytes = 0;
  const rows = [];
  for (const item of items) {
    const { name, protocol, connection } = item ?? {};
    requireState(['http', 'socks5'].includes(protocol) && typeof connection === 'string' &&
      connection.trim() && connection.length <= 65536, 'INVALID_NODE');
    bytes += Buffer.byteLength(connection);
    requireState(bytes <= 4 * 1024 * 1024, 'INVALID_CATALOG');
    const id = secrets.digest(JSON.stringify([source, protocol, connection]));
    requireState(!seen.has(id), 'DUPLICATE_NODE');
    seen.add(id);
    rows.push({ id, name: label(name), protocol, payload: secrets.seal(`node/${source}/${revision}/${id}`, connection) });
  }
  return { rows, ...sealCatalog(secrets, source, revision, rows, groups) };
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
  function pending({ source, attempt }) {
    const row = one('SELECT attempt, status, owner FROM sources WHERE id=?', source);
    requireState(row?.status === 'fetching' && row.attempt === attempt && row.owner === owner.name, 'STALE_REFRESH');
  }
  function fail(ticket, code) {
    write(() => {
      pending(ticket);
      run("UPDATE sources SET status='error', owner=NULL, last_error=? WHERE id=?", code, ticket.source);
    });
  }
  function publish(ticket, prepare) {
    const { source, attempt: revision } = ticket;
    pending(ticket);
    let catalog;
    try {
      const { nodes, groups } = prepare();
      catalog = prepareCatalog(secrets, source, revision, nodes, groups);
    }
    catch (error) { fail(ticket, 'INVALID_CATALOG'); throw error; }
    try {
      return write(() => {
        pending(ticket);
        run('INSERT INTO revisions(source,revision,digest,metadata) VALUES (?,?,?,?)',
          source, revision, catalog.digest, catalog.metadata);
        const insert = db.query('INSERT INTO nodes VALUES (?,?,?,?,?,?)');
        for (const { id, name, protocol, payload } of catalog.rows) insert.run(source, revision, id, name, protocol, payload);
        run("UPDATE sources SET revision=?,status='ready',owner=NULL,succeeded=?,last_error=NULL WHERE id=?", revision, Date.now(), source);
        return revision;
      });
    } catch (error) {
      if (error.message === 'STALE_REFRESH') throw error;
      // The failed transaction rolled back. Never mark a newer attempt failed.
      fail(ticket, 'STORAGE_FAILED');
      throw new Error('STORAGE_FAILED');
    }
  }
  function begin(source, includeURL = false) {
    return write(() => {
      const row = one(`UPDATE sources SET attempt=attempt+1, attempted=?, status='fetching', owner=?, last_error=NULL
        WHERE id=? RETURNING attempt,url`, Date.now(), owner.acquire(), source);
      requireState(row, 'UNKNOWN_SOURCE');
      return { ticket: Object.freeze({ source, attempt: row.attempt }),
        url: includeURL ? secrets.open(`url/${source}`, row.url) : undefined };
    });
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
  return {
    close() {
      if (!db) return;
      for (const job of downloads.values()) job.abort();
      downloads.clear();
      try { owner.close(); } finally { db.close(); db = null; secrets.destroy(); }
    },
    recoverRefreshes() { return write(() => recoverRefreshes(db, directory)); },
    pruneHistory() {
      return write(() => {
        run('INSERT INTO retired_ports SELECT port FROM exits WHERE retired=1');
        run('DELETE FROM exits WHERE retired=1');
        const unused = `SELECT r.source,r.revision FROM revisions r JOIN sources s ON s.id=r.source
          WHERE r.revision<>s.revision AND NOT EXISTS
          (SELECT 1 FROM exits e WHERE e.source=r.source AND e.revision=r.revision)`;
        run(`DELETE FROM nodes WHERE (source,revision) IN (${unused})`);
        return run(`DELETE FROM revisions WHERE (source,revision) IN (${unused})`).changes;
      });
    },
    addSource(name, url) {
      const id = randomUUID();
      run('INSERT INTO sources(id,name,url) VALUES (?,?,?)', id, label(name), secrets.seal(`url/${id}`, sourceURL(url)));
      return id;
    },
    updateSource(id, generation, name, url) {
      const next = sourceURL(url);
      write(() => {
        const row = one('SELECT url, generation FROM sources WHERE id=?', id);
        requireState(row && row.generation === generation, 'STALE_SOURCE');
        const changed = secrets.open(`url/${id}`, row.url) !== next;
        // A changed URL invalidates outstanding tickets but never replaces a frozen snapshot.
        if (changed) {
          run(`UPDATE sources SET name=?,url=?,generation=generation+1,attempt=attempt+1,revision=0,status='idle',owner=NULL,
            attempted=NULL,succeeded=NULL,last_error=NULL WHERE id=?`, label(name), secrets.seal(`url/${id}`, next), id);
        } else run('UPDATE sources SET name=?,generation=generation+1 WHERE id=?', label(name), id);
      });
    },
    removeSource(id, generation) {
      write(() => {
        const current = one('SELECT generation FROM sources WHERE id=?', id);
        requireState(current && current.generation === generation, 'STALE_SOURCE');
        requireState(!one('SELECT 1 FROM exits WHERE source=? AND retired=0', id), 'SOURCE_IN_USE');
        // Retired rows still reserve ports. Detach port reservations before
        // deleting the source and its encrypted historical revisions.
        run('INSERT INTO retired_ports SELECT port FROM exits WHERE source=? AND retired=1', id);
        run('DELETE FROM exits WHERE source=? AND retired=1', id);
        run('DELETE FROM nodes WHERE source=?', id);
        run('DELETE FROM revisions WHERE source=?', id);
        run('DELETE FROM sources WHERE id=?', id);
      });
    },
    sourceURL(id) {
      const row = one('SELECT url FROM sources WHERE id=?', id);
      requireState(row, 'UNKNOWN_SOURCE');
      return secrets.open(`url/${id}`, row.url);
    },
    beginRefresh(source) { return begin(source).ticket; },
    failRefresh(ticket) { fail(ticket, 'FETCH_FAILED'); },
    async refreshSource(source, options = {}, fetcher = fetchSubscription) {
      requireState(options && typeof options === 'object' &&
        (options.timeoutMs === undefined || Number.isInteger(options.timeoutMs) && options.timeoutMs >= 1 && options.timeoutMs <= 60000) &&
        (options.signal === undefined || options.signal instanceof AbortSignal) && typeof fetcher === 'function', 'INVALID_FETCH_OPTIONS');
      const { url, ticket } = begin(source, true);
      downloads.get(source)?.abort();
      const job = new AbortController();
      downloads.set(source, job);
      const signal = options.signal ? AbortSignal.any([job.signal, options.signal]) : job.signal;
      let bytes;
      try {
        bytes = await fetcher(url, { timeoutMs: options.timeoutMs, signal });
      } catch (error) {
        if (!db) throw new Error('PROFILE_CLOSED');
        const known = ['FETCH_TIMEOUT', 'FETCH_CANCELLED', 'DESTINATION_BLOCKED', 'REDIRECT_BLOCKED',
          'REDIRECT_LIMIT', 'RESPONSE_TOO_LARGE', 'UNSUPPORTED_ENCODING', 'HTTP_FAILED'];
        const code = known.includes(error?.message) ? error.message : 'FETCH_FAILED';
        fail(ticket, code); // A newer ticket must keep its own status.
        throw new Error(code);
      } finally {
        if (downloads.get(source) === job) downloads.delete(source);
      }
      if (!db) throw new Error('PROFILE_CLOSED');
      return publish(ticket, () => parseSubscription(bytes));
    },
    // P1 normalized-record fixtures and untrusted subscription bytes share
    // the same ticket checks, atomic publication and rollback path.
    publish(ticket, items) { return publish(ticket, () => ({ nodes: items })); },
    publishSubscription(ticket, input) { return publish(ticket, () => parseSubscription(input)); },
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
    setEnabled(id, generation, enabled) {
      write(() => {
        const row = exit(id, generation);
        requireState(typeof enabled === 'boolean', 'INVALID_STATE');
        if (Boolean(row.enabled) === enabled) return;
        if (enabled) requireState(one('SELECT count(*) AS n FROM exits WHERE enabled=1').n < 5, 'EXIT_LIMIT');
        run('UPDATE exits SET enabled=?,generation=generation+1 WHERE id=?', Number(enabled), id);
      });
    },
    // For local, unbound exits only. No account-facing delete route in P1.
    retireUnbound(id, generation) {
      write(() => {
        requireState(!exit(id, generation).enabled, 'STOP_REQUIRED');
        run("UPDATE exits SET retired=1,auth='',generation=generation+1 WHERE id=?", id);
      });
    },
    // Private backend material. Never expose to the page or log the result.
    material(id, generation) {
      return db.transaction(() => {
        const row = exit(id, generation);
        const { source, revision, node } = row;
        const data = one('SELECT payload,protocol FROM nodes WHERE source=? AND revision=? AND id=?', source, revision, node);
        requireState(data, 'SNAPSHOT_UNAVAILABLE');
        const connection = secrets.open(`node/${source}/${revision}/${node}`, data.payload);
        requireState(secrets.digest(JSON.stringify([source, data.protocol, connection])) === node, 'SNAPSHOT_UNAVAILABLE');
        return { connection, protocol: data.protocol, auth: secrets.open(`exit/${id}`, row.auth) };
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
        const groups = db.query(`SELECT r.* FROM revisions r JOIN sources s
          ON s.id=r.source AND s.revision=r.revision ORDER BY r.rowid`).all()
          .flatMap(row => readCatalog(secrets, row, bySource.get(row.source) ?? []));
        return {
          sources: db.query('SELECT id,name,status,generation,attempt,revision,last_error,attempted,succeeded FROM sources ORDER BY rowid').all(),
          nodes, groups,
          exits: db.query(`SELECT e.id,e.name,e.source,e.revision,e.node,e.generation,e.port,e.enabled,n.name AS nodeName,
            NOT EXISTS(SELECT 1 FROM nodes cur WHERE cur.source=e.source AND cur.revision=s.revision AND cur.id=e.node) AS needsReview
            FROM exits e JOIN sources s ON s.id=e.source JOIN nodes n ON n.source=e.source AND n.revision=e.revision AND n.id=e.node
            WHERE e.retired=0 ORDER BY e.rowid`).all().map(row => ({ ...row, host: '127.0.0.1', enabled: !!row.enabled, needsReview: !!row.needsReview })),
        };
      })();
    },
  };
}
