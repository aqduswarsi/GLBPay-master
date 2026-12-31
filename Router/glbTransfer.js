const { brandName } = require('../config/brand');
const payouts = require('./externalUpi');
const Saving = require('../Models/SavingModel');
const Entry = require('../Models/RenuwalSaving');
const { verifyPin } = require('./verifyPin');

function paise(value) {
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
    if (!match) throw new Error('Invalid ledger amount');
    const units = Number(match[1] + match[2] + (match[3] || '').padEnd(2, '0'));
    if (!Number.isSafeInteger(units)) throw new Error('Amount out of range');
    return units;
}

function balancePaise(account, entries) {
    return entries.reduce((sum, entry) => {
        const next = sum + paise(entry.deposit_amount);
        if (!Number.isSafeInteger(next)) throw new Error('Balance out of range');
        return next;
    }, paise(account.initital_d ?? 0));
}

class Rejected extends Error {}

function accountFilter(value, bank) {
    if (bank) {
        if (!['string', 'number'].includes(typeof value) || !/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
            throw new Rejected(`Invalid ${brandName} account number.`);
        }
        return { saving_number: Number(value) };
    }
    if (typeof value !== 'string' || !/^[a-z0-9._-]+@glbpay$/i.test(value)) {
        throw new Rejected(`Invalid ${brandName} UPI ID.`);
    }
    return { upiIds: value.toLowerCase() };
}

function bankDetails(body) {
    const fields = { name: body.bankName, branch: body.branch, beneficiary: body.receiverName,
        ifsc: body.ifscCode, note: body.note ?? '' };
    for (const [key, value] of Object.entries(fields)) {
        if (typeof value !== 'string' || value.length > 120 || (key !== 'note' && !value.trim()) ||
            /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)) {
            throw new Rejected('Invalid bank details.');
        }
        fields[key] = value.trim();
    }
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(fields.ifsc) ||
        typeof body.receiverAccountNumber !== 'string' || !/^\d{6,24}$/.test(body.receiverAccountNumber)) {
        throw new Rejected('Check the account number and IFSC.');
    }
    return fields;
}

function transfer(bank, otherBank = false) {
    return async (req, res) => {
        const sender = req.cprofile;
        if (!sender?.membership_no) return res.status(401).json({ msg: 'Unauthorized access' });
        const body = req.body || {};
        const { amount, upiPin, note } = body;
        const from = bank ? body.senderAccountNumber : body.senderUpiId;
        const to = bank ? body.receiverAccountNumber : body.receiverUpiId;
        try {
            const details = otherBank ? bankDetails(body) : null;
            if (bank && !otherBank && (body.destination !== 'glb' || body.ifscCode)) {
                throw new Rejected('External bank transfers are unavailable. No money was sent.');
            }
            if (typeof amount !== 'number' || amount < 1 || amount > 200000 ||
                !/^\d+(\.\d{1,2})?$/.test(String(amount))) {
                throw new Rejected('Enter a valid amount with up to two decimal places.');
            }
            const source = { ...accountFilter(from, bank), membership_id: sender.membership_no, isUpiActive: true };
            const external = otherBank || (!bank && typeof to === 'string' && !/@glbpay$/i.test(to));
            if (external && !otherBank && !/^[a-z0-9._-]+@[a-z0-9.-]+$/i.test(to)) throw new Rejected('Invalid UPI ID.');
            if (external && (typeof body.paymentId !== 'string' || !/^[a-f0-9]{24}$/.test(body.paymentId))) {
                throw new Rejected('Refresh the payment screen to start a new transfer.');
            }
            const target = external ? null : accountFilter(to, bank);
            const sources = await Saving.find(source).limit(2).select('+upiPin');
            if (sources.length !== 1) throw new Rejected(`Select a unique active ${brandName} account.`);
            const account = sources[0];
            if (!await verifyPin(account, upiPin, res)) return;

            const transaction = await Saving.db.transaction(async session => {
                // Serialize competing spends before reading the ledger. A write conflict
                // retries the entire transaction against a fresh balance.
                const debit = await Saving.findOneAndUpdate(
                    { ...source, _id: account._id, upiPin: account.upiPin },
                    { $inc: { __v: 1 } }, { session, returnDocument: 'after' }
                );
                if (!debit) throw new Rejected('Sender account changed. Check your details.');
                if (external) {
                    const existing = await payouts.Payout.findById(body.paymentId).session(session);
                    if (existing) {
                        if (Boolean(existing.bank) !== otherBank ||
                            (otherBank && String(existing.sourceId) !== String(debit._id)) ||
                            (otherBank && Object.keys(details).some(k => existing.bank[k] !== details[k])) ||
                            existing.account !== debit.saving_number || existing.from !== String(from) ||
                            existing.to !== to || existing.paise !== paise(amount)) throw new Rejected('Payment ID already used.');
                        return existing;
                    }
                }
                const entries = await Entry.find({ accountno: debit.saving_number }).session(session);
                const before = balancePaise(debit, entries);
                const held = await payouts.heldPaise(debit.saving_number, session);
                if (before - held - paise(amount) < Math.max(0, paise(debit.minimum_d ?? 0))) {
                    throw new Rejected('Insufficient available balance.');
                }

                if (external) {
                    if (!await payouts.paymentOperator()) {
                        throw new Rejected('External payments are temporarily unavailable. No money was deducted.');
                    }
                    if ((!otherBank && body.manualSettlement !== true) || body.localDebit) {
                        throw new Rejected(`Update ${brandName} to continue. No money was deducted.`);
                    }
                    const [order] = await payouts.Payout.create([{
                        _id: body.paymentId, account: debit.saving_number, from, to, paise: paise(amount),
                        holder: debit.account_holder, phone: debit.phone, initialBalance: before / 100,
                        ...(otherBank ? { status: 'bankReview', bank: details } :
                            { status: 'review', expiresAt: new Date(Date.now() + 60000) }),
                        sourceId: debit._id, member: sender.membership_no,
                        qrName: typeof body.qrName === 'string' ? body.qrName.slice(0, 80) : ''
                    }], { session });
                    return order;
                }
                const matches = await Saving.find(target).session(session).limit(2);
                if (matches.length !== 1 || !matches[0].isUpiActive) {
                    throw new Rejected(`No unique active ${brandName} recipient found. No money was sent.`);
                }
                const credit = matches[0];
                if (bank && body.receiverName !== undefined && body.receiverName !== credit.account_holder?.trim()) {
                    throw new Rejected('Recipient changed. Check the account number and name again.');
                }
                if (debit.saving_number === credit.saving_number) throw new Rejected('Cannot pay the same account.');
                function entry(owner, value, description, counterpartyName) {
                    return {
                        accountno: owner.saving_number, holdername: owner.account_holder,
                        phone: owner.phone, branch: owner.branch,
                        deposit_amount: value, deposit_by: description, counterpartyName
                    };
                }
                const kind = bank ? 'Bank transfer' : 'UPI';
                const [sent, received] = await Entry.insertMany([
                    entry(debit, -amount, `${kind} to ${to}`, credit.account_holder),
                    entry(credit, amount, `${kind} from ${sender.name} (${from})`, debit.account_holder)
                ], { session, ordered: true });
                // Abort before commit unless both postings match the authorized transfer.
                if (!sent?._id || !received?._id || String(sent._id) === String(received._id) ||
                    sent.accountno !== debit.saving_number || received.accountno !== credit.saving_number ||
                    paise(sent.deposit_amount) !== -paise(amount) || paise(received.deposit_amount) !== paise(amount)) {
                    throw new Error('Transfer ledger mismatch');
                }
                return {
                    from: { name: sender.name, account: debit.saving_number, ...(!bank && { upiId: from }) },
                    to: { ...(bank ? { account: credit.saving_number } : { upiId: to }),
                        name: credit.account_holder, status: 'completed' },
                    amount, note: note || 'N/A', timestamp: new Date().toISOString(),
                    transactionId: sent._id, creditId: received._id, initialBalance: before / 100, remainingBalance: (before - paise(amount)) / 100
                };
            }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
            if (otherBank) return res.status(200).json({ paymentId: transaction._id });
            if (external) return payouts.respond(res, transaction);
            return res.status(200).json({ msg: 'Payment Success', transaction });
        } catch (error) {
            if (error instanceof Rejected) return res.status(400).json({ msg: error.message });
            return res.status(500).json({ msg: 'Payment not confirmed. Check transaction history before retrying.' });
        }
    };
}

module.exports = { balancePaise, paise, transfer };
