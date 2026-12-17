const test = require('node:test');
const assert = require('node:assert/strict');
process.env.SECRET_KEY = 'temporary-test-key';
const jwt = require('jsonwebtoken');
const Consumer = require('../Models/ConsumerModel');
const Saving = require('../Models/SavingModel');
const Renewal = require('../Models/RenuwalSaving');
const router = require('../Router/AppRouter');

test('authenticated MPIN change and subsequent balance checks', async t => {
    const user = { membership_no: 1, email: 'user@example.invalid' };
    const token = jwt.sign({ email: user.email }, process.env.SECRET_KEY);
    const account = { _id: 'test', membership_id: 1, saving_number: 77, isUpiActive: true, upiPin: '1234' };
    t.mock.method(Consumer, 'findOne', () => ({ select: () => user }));
    t.mock.method(require('../Router/externalUpi'), 'heldPaise', async () => 0);
    t.mock.method(Renewal, 'find', () => []);
    t.mock.method(Saving, 'findOne', filter => ({
        select(fields) {
            assert.equal(fields, '+upiPin');
            assert.equal(filter.membership_id, 1);
            return Object.entries(filter).every(([key, value]) => account[key] === value) ? account : null;
        }
    }));
    t.mock.method(Saving, 'updateOne', (filter, update) => {
        assert.deepEqual(filter, account);
        account.upiPin = update.$set.upiPin;
        return { modifiedCount: 1 };
    });

    async function call(path, body, auth = true) {
        const route = router.stack.find(layer => layer.route?.path === path).route;
        const req = { body, header: () => auth && 'Bearer ' + token };
        const res = {
            status(code) { this.code = code; return this; },
            json(data) { this.data = data; }
        };
        for (const layer of route.stack) {
            await layer.handle(req, res, () => {});
            if (res.code) break;
        }
        return res.code;
    }
    const change = (fields, auth) => call('/change-mpin', {
        accountNumber: 77, oldPin: '1234', newPin: '0123', confirmPin: '0123', ...fields
    }, auth);
    const balance = upiPin => call('/account-balance', { accountNumber: 77, upiPin });
    assert.equal(await change({}, false), 401);
    assert.equal(await change({ accountNumber: 78 }), 404);
    assert.equal(await change({ accountNumber: { $ne: 0 } }), 400);
    assert.equal(await change({ oldPin: '1111' }), 400);
    assert.equal(await change({ confirmPin: '0000' }), 400);
    assert.equal(await change({ newPin: '1234', confirmPin: '1234' }), 400);
    assert.equal(await change({ newPin: '123a', confirmPin: '123a' }), 400);
    assert.equal(account.upiPin, '1234');
    assert.equal(await change(), 200);
    assert.match(account.upiPin, /^\$2/);
    assert.equal(await balance('1234'), 401);
    assert.equal(await balance('0123'), 200);
    assert.equal(await change({ oldPin: '0123', newPin: '5678', confirmPin: '5678' }), 200);
    for (let i = 0; i < 5; i++) assert.equal(await balance('9999'), 401);
    assert.equal(await change(), 429);
    assert.equal(router.stack.some(layer => layer.route?.path === '/get-upi-pin'), false);
});
