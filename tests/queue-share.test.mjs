import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QueueShare } from '../dist/queue/share.js';

test('the shared queue folder gets one group-readable file per printer, replaced in place', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-share-'));
  try {
    assert.equal(QueueShare.fromEnv({}), undefined);
    assert.throws(() => QueueShare.fromEnv({ BAMBU_QUEUE_SHARE_DIR: 'relative' }));
    const share = QueueShare.fromEnv({ BAMBU_QUEUE_SHARE_DIR: dir });
    assert.equal(share.write({ printer: 'X2D', serial: 'ABC123', status: 'empty', jobs: 0 }), true);
    assert.equal(share.write({ printer: 'X2D', serial: 'ABC123', status: 'waiting_for_you', jobs: 1 }), true);
    assert.equal(share.write({ serial: '../escape' }), false);
    assert.deepEqual(fs.readdirSync(dir), ['ABC123.json']);
    const file = path.join(dir, 'ABC123.json');
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    const body = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(body.status, 'waiting_for_you');
    assert.ok(!Number.isNaN(Date.parse(body.updated_at)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
