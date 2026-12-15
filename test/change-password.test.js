const test = require('node:test');
const assert = require('node:assert/strict');
process.env.SECRET_KEY = 'temporary-test-key';
const Consumer = require('../Models/ConsumerModel');
const home = require('../Router/HomeRouter');
const app = require('../Router/AppRouter');

test('consumer login and password changes with an in-memory account', async t => {
    const user = { _id: 'test', email: 'test@example.invalid', membership_no: 1 };
    let stored = 'before';
    t.mock.method(Consumer, 'findOne', query => {
        if (query.membership_no === 1) return { ...user, password: stored };
        assert.deepEqual(query, { email: user.email, _id: user._id });
        return { select(fields) {
            assert.deepEqual(fields, { password: 0 });
            return user;
        }};
    });
    t.mock.method(Consumer, 'findById', id => {
        assert.equal(id, user._id);
        return { select: () => ({ password: stored }) };
    });
    t.mock.method(Consumer, 'findOneAndUpdate', (query, update) => {
        assert.deepEqual(query, { _id: user._id, password: stored });
        stored = update.$set.password;
        return user;
    });

    async function call(router, path, body, token) {
        const route = router.stack.find(layer => layer.route?.path === path).route;
        const req = { body, header: () => token && 'Bearer ' + token };
        const res = {
            status(code) { this.code = code; return this; },
            json(data) { this.data = data; }
        };
        for (const layer of route.stack) {
            await layer.handle(req, res, () => {});
            if (res.code) break;
        }
        return res;
    }
    const login = password => call(home, '/consumer-login', { consumerid: 1, password });
    const { token } = (await login('before')).data;
    assert.ok(token);
    const change = (old_password, new_password) =>
        call(app, '/change-password', { old_password, new_password }, token);
    assert.equal((await call(app, '/change-password', {})).code, 401);
    assert.equal((await change('wrong', 'after')).code, 400);
    assert.equal((await change('before', 'before')).code, 400);
    assert.equal((await change('before', 'a'.repeat(73))).code, 400);
    assert.equal(stored, 'before');
    assert.equal((await change('before', 'after')).code, 200);
    assert.match(stored, /^\$2/);
    assert.equal((await login('before')).code, 401);
    assert.equal((await login('after')).code, 201);
    assert.equal((await change('after', 'another')).code, 200);
});
