import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { explainFailure } from '../src/observability/reader.js';

const path = join(mkdtempSync(join(tmpdir(), 'explain-')), 'trace.sqlite');
const db = new Database(path);
db.exec(`
 CREATE TABLE spans (trace_id, span_id, parent_span_id, started_at, ended_at, name, outcome, failed, attributes);
 CREATE TABLE runs (trace_id, run_id, started_at, ended_at, outcome, error_code, error_message);
 CREATE TABLE errors (trace_id, span_id, occurred_at, operation, message, code, attributes, label);
 CREATE TABLE job_runs (job_id, attempt, trace_id, state, name, at, error_code);
 INSERT INTO runs VALUES ('t','r',1,9,'failed','unavailable',NULL);
 INSERT INTO job_runs VALUES ('j',1,'t','failed','dispatch',9,'unavailable');
 INSERT INTO spans VALUES ('t','b',NULL,5,9,'write','error',1,'{}'),('t','a',NULL,1,4,'read','ok',0,'{}');
 INSERT INTO errors VALUES ('t','b',7,'db.query','no such column: value_json','SQLITE_ERROR','{}',NULL),
 ('t','a',2,'db.query','SQLITE_BUSY',NULL,'{}',NULL),('t','a',3,'model.catalog','stale fallback',NULL,'{}',NULL),
 ('other','b',7,'unknown','unrelated',NULL,'{}',NULL);
 WITH RECURSIVE many(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM many WHERE i<501)
 INSERT INTO spans SELECT 'long',i,NULL,i,i,'work','ok',0,'{}' FROM many;
`);
db.close();

it.each([{ trace: 't' }, { run: 'r' }, { job: 'j' }])('orders only linked evidence for %j without writing', key => {
 const before = readFileSync(path);
 const text = explainFailure({ path, ...key });
 expect(text).toMatch(/recovered.*SQLITE_BUSY[\s\S]*fallback.*stale fallback[\s\S]*final failure.*value_json/);
 expect(text).not.toContain('unrelated');
 expect(readFileSync(path)).toEqual(before);
});

it('distinguishes missing evidence, unreadable stores, recording off and cutoffs', () => {
 expect(explainFailure({ path, trace: 'missing' })).toContain('no cause was recorded');
 expect(explainFailure({ path: path + '.missing', run: 'r' })).toContain('store unreadable');
 expect(explainFailure({ path, trace: 't', recording: false })).toContain('recording off');
 expect(explainFailure({ path, trace: 'long' })).toContain('results cut short');
});
