const { brandName } = require('../config/brand');
const mongoose = require('mongoose');
const Entry = require('../Models/RenuwalSaving');
const Saving = require('../Models/SavingModel');
const Admin = require('../Models/AdminModel');

// A local debit is final in GLB only. It must never enter payout reconciliation.
const Payout = mongoose.model('GlbUpiPayout', new mongoose.Schema({
    ledgerId: { type: mongoose.Schema.Types.ObjectId, default: () => new mongoose.Types.ObjectId() },
    account: Number, from: String, to: String, paise: Number,
    holder: String, phone: String, initialBalance: Number,
    status: { type: String, default: 'pending' }, reference: String,
    nextCheck: Date, expiresAt: Date, decidedAt: Date, operator: mongoose.Schema.Types.ObjectId,
    member: Number, sourceId: mongoose.Schema.Types.ObjectId, qrName: String,
    bank: { type: new mongoose.Schema({
        name: String, ifsc: String, branch: String, beneficiary: String, note: String
    }, { _id: false }) }
}, { timestamps: true }).index({ status: 1, account: 1 }).index({ status: 1, expiresAt: 1 }));

// Reuse the existing operator on single-admin installations. Never select an
// arbitrary admin when multiple accounts exist or a configured ID is invalid.
async function paymentOperator() {
    const id = process.env.GLB_PAYMENT_ADMIN_ID?.trim();
    if (id && !/^[a-f0-9]{24}$/.test(id)) return null;
    const filter = id ? { _id: id } : { publicRegistration: { $ne: true } };
    const admins = await Admin.find(filter).select('_id username').limit(2).lean();
    return admins.length === 1 ? admins[0] : null;
}

function configured() {
    return Boolean(process.env.GLB_PAYOUT_TOKEN && /^https:\/\//.test(process.env.GLB_PAYOUT_URL || ''));
}

async function heldPaise(account, session) {
    const holds = await Payout.find({ account, $or: [
        { status: 'pending' }, { status: 'bankReview' },
        { status: 'review', $expr: { $gt: ['$expiresAt', '$$NOW'] } }
    ] }).session(session || null);
    return holds.reduce((sum, item) => sum + item.paise, 0);
}

async function postDebit(order, session) {
    const description = order.bank
        ? 'Other bank transfer to ' + order.bank.ifsc + ' •••• ' + order.to.slice(-4)
        : order.status === 'debited'
        ? 'GLB debit only (UPI not sent): ' + order.to
        : 'UPI to ' + order.to + ' (From: ' + order.from + ')';
    await Entry.create([{
        _id: order.ledgerId, accountno: order.account, holdername: order.holder,
        phone: order.phone, branch: 'NA', deposit_amount: -order.paise / 100,
        deposit_by: description, counterpartyName: order.bank?.beneficiary
    }], { session });
}

async function settle(order) {
    if (order.status !== 'pending' || !configured()) return order;
    const id = String(order.ledgerId);
    const payload = { id, currency: 'INR', amountPaise: order.paise, recipient: order.to };
    // The server-side GLB payout bridge must guarantee idempotent PUT by ID.
    // Never use a client intent result or a client-supplied settlement status.
    try {
        const response = await fetch(process.env.GLB_PAYOUT_URL.replace(/\/$/, '') + '/' + id, {
            method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { Authorization: 'Bearer ' + process.env.GLB_PAYOUT_TOKEN, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (response.status !== 200) return order;
        const result = await response.json();
        if (Object.keys(payload).some(key => result[key] !== payload[key]) ||
            !['completed', 'failed'].includes(result.status) ||
            typeof result.reference !== 'string' || !result.reference.trim()) return order;

        return await Saving.db.transaction(async session => {
            // Serialize release of the hold and posting with other spends.
            const account = await Saving.findOneAndUpdate({ saving_number: order.account },
                { $inc: { __v: 1 } }, { session });
            if (!account) throw new Error('Missing payout account');
            const updated = await Payout.findOneAndUpdate({ _id: order._id, status: 'pending' },
                { $set: { status: result.status, reference: result.reference } }, { session, returnDocument: 'after' });
            if (!updated) return Payout.findById(order._id).session(session);
            if (result.status === 'completed') await postDebit(updated, session);
            return updated;
        }, { writeConcern: { w: 'majority' } });
    } catch {
        // A timeout or uncertain commit is not proof of failure. Keep the hold.
        return order;
    }
}

async function expireReviews() {
    await Payout.updateMany({ status: 'review', $expr: { $lte: ['$expiresAt', '$$NOW'] } },
        { $set: { status: 'expired' } });
}

async function reconcile() {
    await expireReviews();
    if (!configured()) return;
    const order = await Payout.findOneAndUpdate({ status: 'pending', nextCheck: { $lte: new Date() } },
        { $set: { nextCheck: new Date(Date.now() + 60000) } }, { sort: { nextCheck: 1 }, returnDocument: 'after' });
    if (order) await settle(order);
}

function respond(res, order) {
    if (order.status === 'expired' || order.status === 'rejected') {
        const reason = order.status === 'expired' ? 'Payment timed out.' : 'Payment cancelled.';
        return res.status(422).json({ paymentId: order._id, msg: reason + ` No money was deducted from ${brandName}.` });
    }
    if (order.status === 'review') return res.status(202).json({
        paymentId: order._id, expiresAt: order.expiresAt, now: Date.now()
    });
    const manual = order.status === 'approved';
    if (order.status === 'failed') return res.status(422).json({ msg: 'UPI payout failed. No debit made.' });
    const local = order.status === 'debited';
    if (!manual && !local && order.status !== 'completed') return res.status(202).json({
        msg: 'Payment pending. Funds reserved. Do not pay again.', paymentId: order._id
    });
    return res.status(200).json({ msg: local ? `${brandName} Debit Successful` : 'Payment Success', transaction: {
        ...(manual && { settlement: 'manual', debitStatus: 'posted' }),
        ...(local && { debitStatus: 'posted', remainingBalance: (Math.round(order.initialBalance * 100) - order.paise) / 100 }),
        transactionId: order.ledgerId, paymentId: order._id, externalReference: order.reference,
        from: { account: order.account, upiId: order.from },
        to: { upiId: order.to, name: order.to, status: local ? 'not_sent' : manual ? 'confirmed_manually' : 'completed' },
        amount: order.paise / 100, timestamp: order.updatedAt, initialBalance: order.initialBalance
    } });
}

async function status(req, res) {
    if (!req.cprofile?.membership_no) return res.status(401).json({ msg: 'Unauthorized' });
    const id = req.params.paymentId;
    const missing = () => res.status(404).json({ msg: 'Payment not found' });
    if (!/^[a-f0-9]{24}$/.test(id)) return missing();
    res.set?.('Cache-Control', 'no-store');
    let order = await Payout.findById(id);
    if (!order || order.bank || (order.member && order.member !== Number(req.cprofile.membership_no)) || !await Saving.exists({ saving_number: order.account, membership_id: req.cprofile.membership_no })) {
        return missing();
    }
    if (order.status === 'review') {
        await Payout.updateOne({ _id: id, status: 'review', $expr: { $lte: ['$expiresAt', '$$NOW'] } },
            { $set: { status: 'expired' } });
        order = await Payout.findById(id);
    }
    return respond(res, order);
}

module.exports = { paymentOperator, Payout, configured, heldPaise, postDebit, settle, reconcile, respond, status, expireReviews };
