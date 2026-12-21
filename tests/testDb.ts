import { DatabaseSync } from 'node:sqlite';

import type { BindValue, Db } from '../src/db/types';

/** In-memory SQLite with the same async surface the app uses from expo-sqlite. */
export function openTestDb(): Db {
  const raw = new DatabaseSync(':memory:');
  return {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, params: BindValue[]) {
      return raw.prepare(sql).run(...params);
    },
    async getAllAsync<T>(sql: string, params: BindValue[]) {
      // node:sqlite returns null-prototype rows; copy into plain objects like expo-sqlite does.
      return raw.prepare(sql).all(...params).map((row) => ({ ...row })) as T[];
    },
    async getFirstAsync<T>(sql: string, params: BindValue[]) {
      const row = raw.prepare(sql).get(...params);
      return row ? ({ ...row } as T) : null;
    },
    async withTransactionAsync(task: () => Promise<void>) {
      raw.exec('BEGIN');
      try {
        await task();
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
