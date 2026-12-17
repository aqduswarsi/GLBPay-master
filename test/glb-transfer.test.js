const test = require('node:test');
const assert = require('node:assert/strict');
const Saving = require('../Models/SavingModel');
const Entry = require('../Models/RenuwalSaving');
const { balancePaise, transfer } = require('../Router/glbTransfer');

test('opening deposit and ledger are added in paise', () => {
    assert.equal(balancePaise({ initital_d: '100.20' }, [
        { deposit_amount: -15.15 }, { deposit_amount: 0.1 }
    ]), 8515);
});

test('GLB bank and UPI transfers require both ledger entries in one transaction', async t => {
    const sender = { _id: 'A', membership_id: 1, saving_number: 111, account_holder: 'Alice',
        upiIds: ['a@glbpay'], initital_d: '100', minimum_d: '10', upiPin: '1234', isUpiActive: true };
    const recipient = { saving_number: 222, account_holder: 'Bob', upiIds: ['b@glbpay'], isUpiActive: true };
    t.mock.method(require('../Router/externalUpi'), 'heldPaise', async () => 0);
    t.mock.method(require('../Router/externalUpi'), 'configured', () => false);
    const session = {};
    const ledger = [];
    let failCredit = false;
    let shortCredit = false;
    t.mock.method(Saving, 'find', filter => {
        const matches = [sender, recipient].filter(a =>
            filter.upiIds ? a.upiIds.includes(filter.upiIds) : a.saving_number === filter.saving_number);
        return {
            limit: () => ({ select: () => matches }),
            session(s) { assert.equal(s, session); return { limit: () => matches }; }
        };
    });
    t.mock.method(Saving, 'findOneAndUpdate', (filter, update, opts) => {
        assert.equal(opts.session, session);
        assert.equal(filter._id, sender._id);
        assert.equal(update.$inc.__v, 1);
        return sender;
    });
    t.mock.method(Saving.db, 'transaction', async fn => {
        const start = ledger.length;
        try { return await fn(session); }
        catch (err) { ledger.length = start; throw err; }
    });
    t.mock.method(Entry, 'find', filter => ({
        session(s) {
            assert.equal(s, session);
            return ledger.filter(item => item.accountno === filter.accountno);
        }
    }));
    t.mock.method(Entry, 'insertMany', ([debit, credit], options) => {
        assert.equal(options.session, session);
        ledger.push(debit);
        if (failCredit) throw new Error('credit failed');
        if (shortCredit) credit.deposit_amount -= 0.01;
        ledger.push(credit);
        return [{ ...debit, _id: 'sent' }, { ...credit, _id: 'received' }];
    });
    async function call(overrides = {}, bank = false) {
        const body = { senderUpiId: 'a@glbpay', receiverUpiId: 'b@glbpay',
            senderAccountNumber: 111, receiverAccountNumber: '222', destination: 'glb',
            amount: 35.15, upiPin: '1234', ...overrides };
        const res = { status(code) { this.code = code; return this; }, json(value) { this.data = value; } };
        await transfer(bank)({ cprofile: { membership_no: 1, name: 'Alice' }, body }, res);
        return res;
    }
    for (const bank of [false, true]) {
        const result = await call({}, bank);
        assert.equal(result.code, 200);
        assert.equal(result.data.transaction.creditId, 'received');
        assert.deepEqual(ledger.slice(-2).map(x => [x.accountno, x.deposit_amount]), [[111, -35.15], [222, 35.15]]);
    }
    assert.equal((await call({ amount: 19.71 })).code, 400);
    assert.equal((await call({ upiPin: '9876' })).code, 401);
    assert.equal((await call({ receiverUpiId: 'other@bank' })).code, 400);
    assert.equal((await call({ receiverUpiId: 'a@glbpay' })).code, 400);
    assert.equal((await call({ receiverUpiId: 'missing@glbpay' })).code, 400);
    assert.equal((await call({ destination: undefined }, true)).code, 400);
    assert.equal((await call({ amount: 5.123 })).code, 400);
    assert.equal(balancePaise(recipient, ledger.filter(x => x.accountno === 222)), 7030);
    shortCredit = true;
    assert.equal((await call({ amount: 10 }, true)).code, 500);
    assert.equal(ledger.length, 4);
    shortCredit = false;
    failCredit = true;
    assert.equal((await call({ amount: 10 })).code, 500);
    assert.equal(ledger.length, 4);
});
