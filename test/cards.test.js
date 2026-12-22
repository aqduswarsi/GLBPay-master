const test = require('node:test');
const assert = require('node:assert/strict');
const { cardFor, listCards } = require('../Router/virtualCards');
const VirtualCard = require('../Models/VirtualCard');
const Saving = require('../Models/SavingModel');

test('one stable display number per account during races and number collisions', async () => {
    const rows = new Map();
    let collide = true;
    const model = {
        findById: async id => rows.get(id),
        async create(row) {
            if (collide || rows.has(row._id)) {
                collide = false;
                throw Object.assign(new Error(), { code: 11000 });
            }
            row.status = 'Active';
            rows.set(row._id, row);
            return row;
        }
    };
    const account = { _id: 'a', saving_number: 811485, account_holder: 'A' };
    const [a, b] = await Promise.all([cardFor(account, model), cardFor(account, model)]);
    assert.deepEqual(a, b);
    assert.match(a.displayCode, /^[1-9]\d{2}$/);
    assert.equal((await cardFor(account, model)).displayCode, a.displayCode);
    assert.match(a.number, /^\d{16}$/);
    assert.doesNotMatch(a.number, /0000|1234/);
    assert.equal(a.last4, a.number.slice(-4));
    const other = await cardFor({ ...account, _id: 'b', saving_number: 921485 }, model);
    assert.notEqual(a.number, other.number);
    assert.equal(rows.size, 2);
    delete rows.get('a').displayCode;
    model.updateOne = async (filter, update) => {
        assert.deepEqual(filter, { _id: 'a', displayCode: null });
        rows.get('a').displayCode ??= update.$set.displayCode;
    };
    const migrated = await cardFor(account, model);
    assert.equal(migrated.number, a.number);
    assert.match(migrated.displayCode, /^[1-9]\d{2}$/);
    rows.get('a').status = 'Blocked';
    assert.equal((await cardFor(account, model)).displayCode, null);
    assert.equal((await cardFor(account, model)).number, null);
    assert.ok(VirtualCard.schema.indexes().some(([fields, options]) => fields.number && options.unique));
});

test('account lookup uses only the authenticated membership', async t => {
    let filter;
    t.mock.method(Saving, 'find', query => {
        filter = query;
        return { select: () => ({ lean: async () => [] }) };
    });
    t.mock.method(VirtualCard, 'init', async () => {});
    const res = { set() {}, status(code) { this.code = code; return this; }, json(body) { return body; } };
    await listCards({}, res);
    assert.equal(res.code, 401);
    assert.equal(filter, undefined);
    const out = await listCards({ cprofile: { membership_no: 11 }, body: { membership_id: 22 } }, res);
    assert.deepEqual(filter, { membership_id: 11 });
    assert.deepEqual(out.data, []);
});
