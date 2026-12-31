const test = require('node:test');
const assert = require('node:assert/strict');
const details = require('../Router/historyDetails');
const row = (deposit_by, deposit_amount = -1) => details({ deposit_by, deposit_amount, holdername: 'Me' });

test('history uses the peer address, never the local holder or the From suffix', () => {
    assert.equal(row('UPI to bob@bank (From: me@glbpay)').address, 'bob@bank');
    assert.equal(row('Bank transfer to 123456').name, 'Global Finserv •••• 3456');
    assert.deepEqual(row('UPI from Alice (a@glbpay)', 5), { channel: 'upi', address: 'a@glbpay', name: 'Alice' });
    assert.equal(row('Bank transfer from Bob (222)', 2).address, '222');
    assert.equal(row('GLB debit only (UPI not sent): bob@bank').notSent, true);
    for (const text of ['Cash', 'UPI to invalid', 'UPI to a@bank?am=2', 'Bank transfer to 12x']) {
        assert.equal(row(text).address, undefined);
    }
});
