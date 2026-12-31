const router = require('express').Router();
const mongoose = require('mongoose');
const Saving = require('../Models/SavingModel');
const Entry = require('../Models/RenuwalSaving');
const { authorize } = require('./paymentRequests');
const { balancePaise, paise } = require('./glbTransfer');
const { heldPaise } = require('./externalUpi');

// Private audit data stays off public statement and renewal responses.
// The same ID identifies the receipt, ledger entry and any retry.
const schema = new mongoose.Schema({
    operator: String, source: String, account: Number, holder: String, member: Number,
    reason: String, amount: Number, before: Number, after: Number
}, { timestamps: true });
schema.index({ source: 1, createdAt: -1 });
const Receipt = mongoose.model('CashDeduction', schema);

class Invalid extends Error {}
function check(ok, message) {
    if (!ok) throw new Invalid(message);
}

function handle(fn) {
    return async (req, res) => {
        try {
            const body = req.body || {};
            check(Number.isSafeInteger(body.account) && body.account > 0, 'Enter a valid savings account number.');
            res.json(await fn(body, req.operator));
        } catch (err) {
            if (err instanceof Invalid) return res.status(400).json({ msg: err.message });
            console.error('Cash deduction unavailable', err.name, err.code);
            res.status(503).json({ msg: 'Unable to confirm. Check the account history before starting another deduction.' });
        }
    };
}

async function snapshot(account, session) {
    const matches = await Saving.find({ saving_number: account }).limit(2).session(session).lean();
    check(matches.length === 1, matches.length ? 'Duplicate account number. Check the account records.' : 'Account not found.');
    const [row] = matches;
    const entries = await Entry.find({ accountno: account }).select('deposit_amount').session(session).lean();
    const balance = balancePaise(row, entries);
    const held = await heldPaise(account, session);
    const minimum = Math.max(0, paise(row.minimum_d ?? 0));
    check(Number.isSafeInteger(held) && held >= 0, 'Unable to verify reserved funds.');
    return { source: String(row._id), account, holder: row.account_holder, member: row.membership_id,
        branch: row.branch, balance, held, minimum, available: Math.max(0, balance - held - minimum) };
}

router.use(authorize);
router.post('/lookup', handle(async ({ account }) => {
    const info = await snapshot(account, null);
    const recent = await Receipt.find({ source: info.source }).sort({ createdAt: -1 }).limit(5)
        .select('createdAt reason amount after').lean();
    return { ...info, recent, reference: String(new mongoose.Types.ObjectId()) };
}));

router.post('/approve', handle(async (body, operator) => {
    const { account, source, reference, reason, amount, holder, member, balance } = body;
    check(body.approved === true, 'Approval is required.');
    check([source, reference].every(id => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)), 'Look up the account again.');
    check(typeof reason === 'string' && reason.trim().length >= 3 && reason.length <= 160 &&
        !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(reason), 'Enter a reason of 3 to 160 characters.');
    check(Number.isSafeInteger(amount) && amount > 0 && paise(amount / 100) === amount, 'Invalid amount.');
    const request = { operator, account, source, holder, member, amount, reason: reason.trim(), before: balance };
    return Saving.db.transaction(async session => {
        // Use the same write lock as UPI and bank transfers before checking spendable funds.
        const row = await Saving.findOneAndUpdate({ _id: source, saving_number: account },
            { $inc: { __v: 1 } }, { session });
        check(row, 'Account changed. Look it up again.');
        const prior = await Receipt.findById(reference).session(session).lean();
        if (prior) {
            check(Object.keys(request).every(key => prior[key] === request[key]), 'Reference already used. Check history.');
            return prior;
        }
        const info = await snapshot(account, session);
        check(info.holder === holder && info.member === member && info.balance === balance,
            'Account or balance changed. Look up the account again.');
        check(amount <= info.available, 'Insufficient available balance. Check reserved funds and minimum balance.');
        const [receipt] = await Receipt.create([{ ...request, _id: reference, after: balance - amount }], { session });
        await Entry.create([{ _id: reference, accountno: account, holdername: holder, phone: row.phone,
            branch: row.branch, deposit_amount: -amount / 100, deposit_by: 'Cash withdrawal', cashWithdrawal: true }], { session });
        return receipt;
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
}));

module.exports = router;
