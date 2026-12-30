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
    const { decide } = require('../Router/paymentRequests');
    await mongoose.connect('mongodb://127.0.0.1:37543/glb_test_' + new mongoose.Types.ObjectId() +
        '?replicaSet=glbTest', { serverSelectionTimeoutMS: 3000 });
    t.after(async () => { await mongoose.disconnect(); });
    const operator = new mongoose.Types.ObjectId();
    process.env.GLB_PAYMENT_ADMIN_ID = String(operator);
    process.env.SECRET_KEY = 'local-test-key';
    const Admin = require('../Models/AdminModel');
    const jwt = require('jsonwebtoken');
    await Admin.collection.insertOne({ _id: operator, username: 'operator' });
    const adminRouter = require('../Router/paymentRequests').router;
    const auth = adminRouter.stack[0].handle;
    async function adminAccess(claims) {
        const req = { get: () => 'Bearer ' + jwt.sign(claims, process.env.SECRET_KEY) };
        const res = { set() {}, sendStatus(code) { return code; } };
        let granted = false;
        const denied = await auth(req, res, () => { granted = true; });
        return granted ? req.operator : denied;
    }
    const claims = { role: 'admin', sub: String(operator), username: 'operator' };
    assert.equal(await adminAccess(claims), String(operator));
    assert.equal(await adminAccess({ ...claims, role: 'consumer' }), 403);
    assert.equal(await adminAccess({ ...claims, sub: String(new mongoose.Types.ObjectId()) }), 403);
    const decision = (id, action) => decide(id, action, operator);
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
        const res = { code: 200, set() {}, sendStatus(code) { this.code = code; }, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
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
    const lookup = number => route(app, '/account-recipient', { accountNumber: number }, 2);
    assert.equal((await lookup('111x')).code, 400);
    assert.equal((await lookup('333')).code, 409);
    const verified = await lookup('111');
    assert.deepEqual(verified.data, { accountNumber: '111', name: 'Alice' });
    const changed = await route(app, '/bank-transfer', { senderAccountNumber: 222, receiverAccountNumber: 111,
        receiverName: 'Different', amount: 15, destination: 'glb', upiPin: '1234' }, 2);
    assert.equal(changed.code, 400);
    assert.equal((await balance(2)).balance, 127.35);
    const bank = await route(app, '/bank-transfer', { senderAccountNumber: 222, receiverAccountNumber: 111,
        receiverName: verified.data.name, amount: 15, destination: 'glb', upiPin: '1234' }, 2);
    assert.equal(bank.code, 200);
    assert.equal((await balance(1)).balance, 15);
    assert.equal((await balance(2)).balance, 112.35);
    const history = (await route(app, '/all-txn', {}, 2)).data.data;
    const outgoing = history.find(t => t.channel === 'bank');
    assert.equal(outgoing.name, 'Alice');
    assert.equal(outgoing.address, '111');
    assert.equal(outgoing.type, 'DEBIT');
    const incoming = history.find(t => t.channel === 'upi');
    assert.equal(incoming.address, 'a@glbpay');
    assert.equal(incoming.type, 'CREDIT');
    assert.ok(history.every(t => t.account === 222));
    const paymentId = String((await route(app, '/get-all-active-upi')).data.paymentId);
    const external = { manualSettlement: true, receiverUpiId: '9452919272@ibl', amount: 10, paymentId };
    process.env.GLB_PAYMENT_ADMIN_ID = 'invalid';
    assert.equal((await send(external)).code, 400);
    delete process.env.GLB_PAYMENT_ADMIN_ID;
    const second = new mongoose.Types.ObjectId();
    await Admin.collection.insertOne({ _id: second, username: 'another' });
    assert.equal(await adminAccess(claims), 503);
    assert.equal((await send(external)).code, 400);
    await Admin.collection.updateOne({ _id: second }, { $set: { publicRegistration: true } });
    assert.equal(await adminAccess(claims), String(operator));
    assert.equal(await adminAccess({ ...claims, sub: String(second), username: 'another' }), 403);
    assert.equal((await route(app, '/upi-request', { ...external, senderUpiId: 'a@glbpay', upiPin: '1234' })).code, 202);
    assert.equal((await send(external)).code, 202);
    const queue = await route(adminRouter, '/');
    assert.equal(queue.data.pending.length, 1);
    assert.equal(queue.data.pending[0].paise, 1000);
    assert.equal(queue.data.pending[0].phone, undefined);
    assert.equal(queue.data.pending[0].to, external.receiverUpiId);
    const ttl = queue.data.pending[0].expiresAt.getTime() - queue.data.now;
    assert.ok(ttl > 50000 && ttl <= 60000);
    assert.equal((await balance(1)).held, 10);
    assert.equal((await send({ amount: 6 })).code, 400);
    const list = async () => (await route(home, '/admin/external-transactions')).data.data;
    assert.equal((await list()).length, 0);
    outcome = 'completed';
    const check = member => route(app, '/upi-transfer/:paymentId', { paymentId }, member);
    assert.equal((await check(2)).code, 404);
    assert.equal((await check(1)).code, 202);
    await payout.reconcile();
    assert.equal((await check(1)).code, 202);
    assert.equal((await list()).length, 0);
    assert.equal((await decision(paymentId, 'approve')).status, 'approved');
    assert.equal(await decision(paymentId, 'reject'), null);
    const success = await check(1);
    assert.equal(success.code, 200);
    assert.equal(success.data.transaction.settlement, 'manual');
    assert.equal(success.data.transaction.to.status, 'confirmed_manually');
    assert.equal(success.data.transaction.externalReference, undefined);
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
    const rejected = { ...external, paymentId: String(new mongoose.Types.ObjectId()) };
    assert.equal((await send(rejected)).code, 202);
    assert.equal((await decision(rejected.paymentId, 'reject')).status, 'rejected');
    assert.equal((await send(rejected)).code, 422);
    const expired = { ...external, paymentId: String(new mongoose.Types.ObjectId()) };
    assert.equal((await send(expired)).code, 202);
    await payout.Payout.updateOne({ _id: expired.paymentId }, { expiresAt: new Date(0) });
    assert.equal(await decision(expired.paymentId, 'approve'), null);
    assert.equal((await balance(1)).held, 0);
    assert.equal((await route(app, '/upi-transfer/:paymentId', expired)).code, 422);
    assert.equal((await send(expired)).code, 422);
    assert.equal(global.fetch.mock.callCount(), 0);
    // Legacy provider orders still reconcile independently.
    await payout.Payout.create({ account: 111, paise: 1000, to: external.receiverUpiId,
        status: 'pending', nextCheck: new Date(0) });
    await payout.reconcile();
    assert.equal(global.fetch.mock.callCount(), 1);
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
    assert.equal(config.manualSettlement, true);
    const local = overrides => route(app, '/upi-transfer', { senderUpiId: 'c@glbpay',
        receiverUpiId: '9452919272@axl', paymentId: String(config.paymentId),
        amount: 70.35, upiPin: '1234', manualSettlement: true, ...overrides }, 3);
    assert.equal((await local({ manualSettlement: false })).code, 400);
    assert.equal((await local({ upiPin: '9999' })).code, 401);
    assert.equal((await local({ amount: 70.36 })).code, 400);
    const before = await balance(3);
    assert.equal(before.balance, 70.35);
    const [first, retry] = await Promise.all([local(), local()]);
    assert.equal(first.code, 202);
    assert.equal(retry.code, 202);
    assert.equal((await balance(3)).held, 70.35);
    const approvals = await Promise.all([decision(config.paymentId, 'approve'), decision(config.paymentId, 'approve')]);
    assert.equal(approvals.filter(Boolean).length, 1);
    const tx = (await local()).data.transaction;
    assert.equal(tx.to.status, 'confirmed_manually');
    assert.equal(tx.debitStatus, 'posted');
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
    assert.match(debits[0].description, /UPI to 9452919272@axl/);
    assert.equal(await Entry.countDocuments({ accountno: 9452919272 }), 0);
    process.env.GLB_PAYOUT_TOKEN = 'test';
    assert.equal((await local()).data.transaction.to.status, 'confirmed_manually');
    assert.equal((await balance(3)).balance, 0);

    // Pay to Contact resolves the activated primary address, just like a GLB QR.
    const phone = '9876543210';
    const primary = '91' + phone + '@glbpay';
    const contact = number => route(app, '/contact-recipient', { phone: number }, 4);
    await Saving.collection.insertMany([
        { ...base, membership_id: 4, saving_number: 444, account_holder: 'Sender', initital_d: '50', upiIds: ['sender@glbpay'] },
        { ...base, membership_id: 5, saving_number: 555, account_holder: 'Recipient', initital_d: '0', upiIds: [primary] },
        { ...base, membership_id: 5, saving_number: 556, account_holder: 'Secondary', initital_d: '0', upiIds: [phone + '-3@glbpay'] }
    ]);
    assert.equal((await contact('invalid')).code, 400);
    assert.deepEqual((await contact('9876543211')).data, { kind: 'external' });
    const match = await contact(phone);
    assert.deepEqual(match.data, { kind: 'glb', upiId: primary, name: 'Recipient' });
    const paid = await route(app, '/upi-transfer', { senderUpiId: 'sender@glbpay',
        receiverUpiId: match.data.upiId, amount: 12.50, upiPin: '1234' }, 4);
    assert.equal(paid.code, 200);
    assert.equal(paid.data.transaction.to.status, 'completed');
    assert.equal((await balance(4)).balance, 37.50);
    assert.equal((await balance(5)).balance, 12.50);
    assert.equal(await Entry.countDocuments({ accountno: 556 }), 0);
    await Saving.updateOne({ saving_number: 555 }, { isUpiActive: false });
    assert.equal((await contact(phone)).code, 409);
    await Saving.updateOne({ saving_number: 555 }, { isUpiActive: true });
    await Saving.updateOne({ saving_number: 556 }, { upiIds: [phone + '@glbpay'] });
    assert.equal((await contact(phone)).code, 409);

    const other = { paymentId: String(new mongoose.Types.ObjectId()), senderAccountNumber: 444,
        receiverAccountNumber: '000123456789', receiverName: 'Beneficiary', ifscCode: 'ABCD0123456',
        bankName: 'Example Bank', branch: 'Main', note: 'Rent', amount: 25.25, upiPin: '1234' };
    const submit = changes => route(app, '/other-bank', { ...other, ...changes }, 4);
    assert.equal((await submit({ ifscCode: 'bad' })).code, 400);
    assert.equal((await submit({ upiPin: '9999' })).code, 401);
    assert.equal((await submit()).code, 200);
    assert.equal((await submit()).code, 200);
    assert.equal((await submit({ receiverName: 'Changed' })).code, 400);
    await payout.expireReviews();
    assert.equal((await balance(4)).balance, 37.5);
    assert.equal((await balance(4)).held, 25.25);
    const bankQueue = (await route(adminRouter, '/')).data;
    assert.equal(bankQueue.bankPending[0].bank.note, 'Rent');
    assert.equal(bankQueue.bankPending[0].to, '000123456789');
    assert.ok(!bankQueue.pending.some(x => String(x._id) === other.paymentId));
    assert.equal((await route(app, '/bank-receipts', {}, 5)).data.data.length, 0);
    assert.equal((await submit({ paymentId: String(new mongoose.Types.ObjectId()) })).code, 400);
    await decision(other.paymentId, 'reject');
    assert.equal((await balance(4)).held, 0);
    assert.equal((await balance(4)).balance, 37.5);
    const id = String(new mongoose.Types.ObjectId());
    assert.equal((await submit({ paymentId: id })).code, 200);
    const decisions = await Promise.all([decision(id, 'approve'), decision(id, 'approve')]);
    assert.equal(decisions.filter(Boolean).length, 1);
    assert.equal((await balance(4)).balance, 12.25);
    assert.equal((await balance(4)).held, 0);
    assert.equal((await route(app, '/recent-txn', {}, 4)).data.data[0].name, 'Beneficiary');
    assert.equal((await route(app, '/all-txn', {}, 4)).data.data[0].channel, 'otherBank');
    const bankRows = (await route(app, '/bank-receipts', {}, 4)).data.data;
    assert.equal(bankRows.find(row => String(row._id) === id).status, 'approved');
});
