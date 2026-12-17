const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

// Opt in only for the local test replica set. Never use the application's DB URI.
test('combined balances, atomic transfers, external settlement and website reports', {
    skip: process.env.GLB_TEST_REPLICA !== '1'
}, async t => {
    const app = require('../Router/AppRouter');
    const home = require('../Router/HomeRouter');
    const Saving = require('../Models/SavingModel');
    const Entry = require('../Models/RenuwalSaving');
    const payout = require('../Router/externalUpi');
    await mongoose.connect('mongodb://127.0.0.1:37543/glb_test_' + new mongoose.Types.ObjectId() +
        '?replicaSet=glbTest', { serverSelectionTimeoutMS: 3000 });
    t.after(async () => { await mongoose.disconnect(); });
    await Promise.all([Saving.init(), Entry.init(), payout.Payout.init()]);
    process.env.GLB_PAYOUT_URL = 'https://payout.invalid/orders';
    process.env.GLB_PAYOUT_TOKEN = 'test';
    let outcome = 'pending';
    t.mock.method(global, 'fetch', async (url, opts) => {
        const payload = JSON.parse(opts.body);
        assert.equal(payload.recipient, '9452919272@ibl');
        assert.equal(payload.amountPaise, 1000);
        return { status: 200, json: async () => ({ ...payload, status: outcome, reference: 'TEST123' }) };
    });
    const base = { branch: 'Main', phone: '123', isUpiActive: true, upiPin: '1234', minimum_d: '0' };
    await Saving.collection.insertMany([
        { ...base, membership_id: 1, saving_number: 111, account_holder: 'Alice', initital_d: '100.20', upiIds: ['a@glbpay'] },
        { ...base, membership_id: 2, saving_number: 222, account_holder: 'Bob', initital_d: '2', upiIds: ['b@glbpay'] }
    ]);
    await Entry.create({ accountno: 111, holdername: 'Alice', phone: '123', branch: 'Main',
        deposit_amount: 25.15, deposit_by: 'BANK' });
    async function route(router, path, body = {}, member = 1) {
        const handler = router.stack.find(r => r.route?.path === path).route.stack.at(-1).handle;
        const res = { code: 200, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
        await handler({ body, cprofile: { membership_no: member, name: 'Alice' }, query: {},
            params: { consumerId: String(member), paymentId: body.paymentId } }, res);
        return res;
    }
    const balance = async member => (await route(app, '/account-balance',
        { accountNumber: member * 111, upiPin: '1234' }, member)).data.data;
    const send = body => route(app, '/upi-transfer', { senderUpiId: 'a@glbpay', receiverUpiId: 'b@glbpay',
        upiPin: '1234', amount: 125.35, ...body });
    assert.equal((await balance(1)).balance, 125.35);
    const responses = await Promise.all([send(), send()]);
    assert.deepEqual(responses.map(r => r.code).sort(), [200, 400]);
    assert.equal((await balance(1)).balance, 0);
    assert.equal((await balance(2)).balance, 127.35);
    const report = async member => (await route(home, '/consumer-txn/:consumerId', {}, member)).data.data;
    assert.ok((await report(1)).some(x => x.amount === -125.35 && x.type === 'DEBIT'));
    assert.ok((await report(2)).some(x => x.amount === 125.35 && x.type === 'CREDIT'));
    const bank = await route(app, '/bank-transfer', { senderAccountNumber: 222, receiverAccountNumber: 111,
        amount: 15, destination: 'glb', upiPin: '1234' }, 2);
    assert.equal(bank.code, 200);
    const paymentId = String((await route(app, '/get-all-active-upi')).data.paymentId);
    const external = { receiverUpiId: '9452919272@ibl', amount: 10, paymentId };
    assert.equal((await send(external)).code, 202);
    assert.equal((await balance(1)).held, 10);
    assert.equal((await send({ amount: 6 })).code, 400);
    const list = async () => (await route(home, '/admin/external-transactions')).data.data;
    assert.equal((await list()).length, 0);
    outcome = 'completed';
    const check = member => route(app, '/upi-transfer/:paymentId', { paymentId }, member);
    assert.equal((await check(2)).code, 404);
    assert.equal((await check(1)).code, 202);
    await payout.Payout.updateOne({ _id: paymentId }, { nextCheck: new Date(0) });
    await payout.reconcile();
    const success = await check(1);
    assert.equal(success.code, 200);
    assert.equal(success.data.transaction.externalReference, 'TEST123');
    assert.equal((await send(external)).code, 200);
    assert.equal((await balance(1)).balance, 5);
    assert.equal((await balance(1)).held, 0);
    const rows = await list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, -10);
    assert.equal(rows[0].account, 111);
    assert.match(rows[0].description, /9452919272@ibl/);
    assert.ok((await report(1)).some(x => x.branch === 'NA' && x.amount === -10));
    const all = (await route(home, '/fetch-all-renuwal-list')).data.data;
    assert.deepEqual(all.filter(x => !['ONLINE','BANK'].includes(x.deposit_by)).map(x => x.deposit_amount)
        .sort((a,b) => a-b), [-125.35, -15, -10, 15, 125.35]);
    assert.equal(await Entry.countDocuments({ accountno: 9452919272 }), 0);
    await Entry.create({ accountno: 111, holdername: 'Alice', phone: '123', branch: 'Main',
        deposit_amount: 10, deposit_by: 'ONLINE' });
    outcome = 'failed';
    assert.equal((await send({ ...external, paymentId: String(new mongoose.Types.ObjectId()) })).code, 422);
    assert.equal((await balance(1)).held, 0);
    assert.equal((await balance(1)).balance, 15);
    assert.equal((await list()).length, 1);

    // Fresh account with both opening and renewal deposits, no payout service.
    delete process.env.GLB_PAYOUT_TOKEN;
    await Saving.collection.insertOne({ ...base, membership_id: 3, saving_number: 333,
        account_holder: 'Test', initital_d: '50.20', upiIds: ['c@glbpay'] });
    await Entry.create({ accountno: 333, holdername: 'Test', phone: '123', branch: 'Main',
        deposit_amount: 20.15, deposit_by: 'ONLINE' });
    const config = (await route(app, '/get-all-active-upi', {}, 3)).data;
    assert.equal(config.localDebit, true);
    const local = overrides => route(app, '/upi-transfer', { senderUpiId: 'c@glbpay',
        receiverUpiId: '9452919272@axl', paymentId: String(config.paymentId),
        amount: 70.35, upiPin: '1234', localDebit: true, ...overrides }, 3);
    assert.equal((await local({ localDebit: false })).code, 400);
    assert.equal((await local({ upiPin: '9999' })).code, 401);
    assert.equal((await local({ amount: 70.36 })).code, 400);
    const before = await balance(3);
    assert.equal(before.balance, 70.35);
    const [first, retry] = await Promise.all([local(), local()]);
    assert.equal(first.code, 200);
    assert.equal(retry.code, 200);
    const tx = first.data.transaction;
    assert.equal(String(tx.transactionId), String(retry.data.transaction.transactionId));
    assert.equal(tx.to.status, 'not_sent');
    assert.equal(tx.debitStatus, 'posted');
    assert.equal(tx.remainingBalance, 0);
    assert.equal((await balance(3)).balance, 0);
    const after = await balance(3);
    assert.equal(after.held, 0);
    // Re-read persisted postings independently of the API and transaction session.
    const saved = await Saving.collection.findOne({ saving_number: 333 });
    const ledger = await Entry.collection.find({ accountno: 333 }).toArray();
    assert.equal(saved.initital_d, '50.20');
    assert.equal(ledger.length, 2);
    const total = ledger.reduce((sum, row) => sum + Math.round(row.deposit_amount * 100),
        Math.round(Number(saved.initital_d) * 100));
    assert.equal(total, Math.round(after.balance * 100));
    assert.equal(Math.round((before.balance - after.balance) * 100), 7035);
    assert.equal((await local({ amount: 1 })).code, 400);
    const debits = (await list()).filter(row => row.account === 333);
    assert.equal(debits.length, 1);
    assert.equal(debits[0].branch, 'NA');
    assert.equal(debits[0].amount, -70.35);
    assert.equal(debits[0].type, 'DEBIT');
    assert.match(debits[0].description, /UPI not sent.*9452919272@axl/);
    assert.equal(await Entry.countDocuments({ accountno: 9452919272 }), 0);
    process.env.GLB_PAYOUT_TOKEN = 'test';
    assert.equal((await local()).data.transaction.to.status, 'not_sent');
    assert.equal((await balance(3)).balance, 0);
});
