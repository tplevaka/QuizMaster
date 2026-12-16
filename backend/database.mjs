import { DatabaseSync } from 'node:sqlite';

export async function connectDatabase(filename, remote) {
  if (remote) {
    const { createClient } = await import('@libsql/client');
    const client = createClient(remote);
    return {
      exec: sql => client.executeMultiple(sql),
      async all(sql, ...args) {
        return (await client.execute({ sql, args })).rows;
      },
      async get(sql, ...args) {
        return (await client.execute({ sql, args })).rows[0];
      },
      async run(sql, ...args) {
        const result = await client.execute({ sql, args });
        return { changes: result.rowsAffected, lastInsertRowid: result.lastInsertRowid };
      },
      close: () => client.close(),
    };
  }

  const db = new DatabaseSync(filename);
  return {
    exec: sql => db.exec(sql),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    get: (sql, ...args) => db.prepare(sql).get(...args),
    run: (sql, ...args) => db.prepare(sql).run(...args),
    close: () => db.close(),
  };
}
