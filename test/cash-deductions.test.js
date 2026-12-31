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
        initital_d: '100', minimum_d: '10', phone: '9876543210', branch: 'Main' });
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
    assert.equal(info.available, 8000);
    assert.equal('minimum' in info, false);
    const search = async query => (await call(root + 'lookup', { query })).json();
    assert.equal((await search('123')).phone, '9876543210');
    assert.equal((await search('919876543210')).account, 123);
    await Saving.collection.insertOne({ saving_number: 456, membership_id: 10, account_holder: 'Second',
        initital_d: '145', minimum_d: '69', phone: '9876543210', branch: 'Main' });
    const { matches } = await search('9876543210');
    assert.deepEqual(matches.map(row => row.account), [123, 456]);
    assert.equal((await call(root + 'lookup', { account: 456, source: info.source })).status, 400);
    const selected = await (await call(root + 'lookup', matches[1])).json();
    assert.equal(selected.available, 14500);
    await require('../Models/ConsumerModel').collection.insertOne({ membership_no: 10, phone: '9988776655' });
    assert.equal((await search('9988776655')).account, 456);
    assert.equal((await call(root + 'lookup', { query: 'invalid' })).status, 400);
    const data = { ...info, approved: true, amount: 6001, reason: 'Cash voucher 37' };
    assert.equal((await call(root + 'approve', data, 'consumer')).status, 403);
    for (const patch of [{ approved: false }, { amount: -1 }, { amount: 1.5 }, { reason: '' },
        { amount: 8001 }, { holder: 'Other' }]) {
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
    assert.equal(latest.available, 1999);
    assert.equal(latest.recent.length, 1);
    const race = await Promise.all([approve({ ...data, ...latest, amount: 1999 }),
        approve({ ...data, ...latest, reference: String(new mongoose.Types.ObjectId()), amount: 1999 })]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    assert.equal((await lookup()).available, 0);
    const full = await approve({ ...selected, approved: true, amount: 14500, reason: 'Cash paid' });
    assert.equal((await full.json()).after, 0);
});
