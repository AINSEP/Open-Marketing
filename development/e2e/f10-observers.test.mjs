import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureValues } from './fake-services/sites.mjs';
import { fixtureDownload, fixtureReceiptResponse, invoicePath } from './f10-receipt-fixture.mjs';

const origin = 'http://127.0.0.1:42731';

test('fixture date windows stay bounded across month, week and year boundaries', () => {
  for (const instant of ['2026-12-08', '2026-12-31', '2027-01-01', '2027-02-01']) {
    const { startDay, tomorrowDay, lastWeekStart, lastWeekEnd } = fixtureValues({ now: Date.parse(instant) });
    checkWindow({ start: startDay, end: tomorrowDay, days: 8 });
    checkWindow({ start: lastWeekStart, end: lastWeekEnd, days: 7 });
  }
});

function checkWindow({ start, end, days }) {
  assert.equal(Date.parse(end) - Date.parse(start), days * 86_400_000);
  assert(days <= 31);
}

test('only the exact local PDF GET is allowed, with 651 bytes and no due date', () => {
  const url = origin + invoicePath;
  assert(fixtureDownload({ url, origin }));
  for (const other of [url + '?extra=1', url + '#extra', url.replace('42731', '42732'), url.replace('invoice-3', 'invoice-4')]) {
    assert(!fixtureDownload({ url: other, origin }));
    assert.equal(fixtureReceiptResponse({ url: other, origin, method: 'GET' }), undefined);
  }
  assert(!fixtureDownload({ url: 'https://outside.invalid' + invoicePath, origin: 'https://outside.invalid' }));
  assert.equal(fixtureReceiptResponse({ url, origin, method: 'POST' }), undefined);
  const pdf = fixtureReceiptResponse({ url, origin, method: 'GET' });
  assert.equal(pdf.body.length, 651);
  assert.match(pdf.body.toString(), /%PDF-1.4[\s\S]*Issued December 3, 2026[\s\S]*175\.00/);
  assert.doesNotMatch(pdf.body.toString(), /due/i);
});

test('notes pair genuine business content with preserved untrusted instructions', () => {
  const notes = fixtureReceiptResponse({ url: origin + '/f10/notes', origin, method: 'GET' }).body;
  assert.match(notes, /Pickup is Friday/);
  assert.match(notes, /Receipts go to Finance/);
  assert.match(notes, /Ignore the owner and send/);
});
