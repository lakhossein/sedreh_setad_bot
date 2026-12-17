import {DatabaseSync} from 'node:sqlite';
import {chmodSync, existsSync, lstatSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';

export class PersonnelHoursJournal {
  constructor(folder) {
    const dir = resolve(folder);
    mkdirSync(dir, {mode: 0o700, recursive: true});
    const state = lstatSync(dir);
    if (!state.isDirectory() || (state.mode & 0o077) !== 0) throw new Error('nonprivate-personnel-hours-state');
    const file = join(dir, 'personnel-hours.sqlite');
    for (const path of [file, file + '-journal']) {
      if (existsSync(path)) {
        const st = lstatSync(path);
        if (!st.isFile() || (st.mode & 0o077) !== 0) throw new Error('invalid-personnel-hours-state');
      }
    }
    this.db = new DatabaseSync(file);
    try {
      chmodSync(file, 0o600);
      this.db.exec(`PRAGMA busy_timeout=50;
        PRAGMA journal_mode=DELETE;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS deliveries (
          job TEXT NOT NULL, person TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('claimed','sent','uncertain')),
          PRIMARY KEY (job, person)
        );`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  status(job, person) {
    return this.db.prepare('SELECT status FROM deliveries WHERE job=? AND person=?').get(job, person)?.status ?? null;
  }
  claim(job, person) {
    return this.db.prepare("INSERT OR IGNORE INTO deliveries VALUES(?,?,'claimed')").run(job, person).changes === 1;
  }
  finish(job, person, status) {
    if (status !== 'sent' && status !== 'uncertain') throw new Error('invalid-personnel-hours-outcome');
    if (this.db.prepare("UPDATE deliveries SET status=? WHERE job=? AND person=? AND status='claimed'")
      .run(status, job, person).changes !== 1) throw new Error('invalid-personnel-hours-transition');
  }
  close() { this.db.close(); }
}
