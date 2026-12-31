const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const express = require('express');

test('cash withdrawal authorization, reservations, atomic posting and retry', {
    skip: process.env.GLB_TEST_REPLICA !== '1'
}, async t => {
    const id = new mongoose.Types.ObjectId();
    process.env.GLB_PAYMENT_ADMIN_ID = String(id);
    process.env.SECRET_KEY = 'local-cash-test';
    const home = require('../Router/HomeRouter');
    const Admin = require('../Models/AdminModel');
    const Saving = require('../Models/SavingModel');
    const Entry = require('../Models/RenuwalSaving');
    const { Payout } = require('../Router/externalUpi');
    await mongoose.connect('mongodb://127.0.0.1:37543/glb_test_cash_' + id + '?replicaSet=glbTest',
        { serverSelectionTimeoutMS: 3000 });
    t.after(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
    await Promise.all([Saving.init(), Entry.init(), Payout.init(), mongoose.model('CashDeduction').init()]);
    await Admin.collection.insertOne({ _id: id, username: 'cashier' });
    await Saving.collection.insertOne({ saving_number: 123, membership_id: 9, account_holder: 'Test',
        initital_d: '100', minimum_d: '10', phone: '000', branch: 'Main' });
    await Payout.collection.insertOne({ account: 123, status: 'bankReview', paise: 2000 });
    const app = express().use(express.json()).use(home);
    const server = app.listen(0, '127.0.0.1');
    await require('events').once(server, 'listening');
    t.after(() => server.close());
    const token = role => jwt.sign({ role, username: 'cashier', sub: String(id) }, process.env.SECRET_KEY);
    const call = (path, body, role = 'admin', method = 'POST') =>
        fetch('http://127.0.0.1:' + server.address().port + '/' + path, { method,
            headers: { Authorization: 'Bearer ' + token(role), 'Content-Type': 'application/json' },
            body: JSON.stringify(body) });
    const root = 'admin/cash-deductions/';
    const lookup = async () => (await call(root + 'lookup', { account: 123 })).json();
    const approve = body => call(root + 'approve', body);
    const info = await lookup();
    assert.equal(info.available, 7000);
    const data = { ...info, approved: true, amount: 6001, reason: 'Cash voucher 37' };
    assert.equal((await call(root + 'approve', data, 'consumer')).status, 403);
    for (const patch of [{ approved: false }, { amount: -1 }, { amount: 1.5 }, { reason: '' },
        { amount: 7001 }, { holder: 'Other' }]) {
        assert.equal((await approve({ ...data, ...patch })).status, 400);
    }
    const results = await Promise.all([approve(data), approve(data)]);
    for (const result of results) assert.equal((await result.json()).after, 3999);
    assert.equal((await approve({ ...data, amount: 10 })).status, 400);
    assert.equal((await approve({ ...data, reference: String(new mongoose.Types.ObjectId()), amount: 10 })).status, 400);
    assert.equal((await call('update-renuwal-saving/' + info.reference, { deposit_amount: 5 }, 'admin', 'PUT')).status, 403);
    assert.equal((await call('delete-renuwal-saving/' + info.reference, {}, 'admin', 'DELETE')).status, 404);
    assert.equal(await Entry.countDocuments(), 1);
    const entry = await Entry.findById(info.reference);
    assert.equal(entry.deposit_amount, -60.01);
    assert.equal(require('../Router/historyDetails')(entry).name, 'Cash withdrawal');
    const latest = await lookup();
    assert.equal(latest.available, 999);
    assert.equal(latest.recent.length, 1);
    const race = await Promise.all([approve({ ...data, ...latest, amount: 999 }),
        approve({ ...data, ...latest, reference: String(new mongoose.Types.ObjectId()), amount: 999 })]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    assert.equal((await lookup()).available, 0);
});
