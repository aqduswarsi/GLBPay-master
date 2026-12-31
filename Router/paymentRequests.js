const router = require('express').Router();
const jwt = require('jsonwebtoken');
const Saving = require('../Models/SavingModel');
const { Payout, postDebit, expireReviews, paymentOperator } = require('./externalUpi');

// Only the designated operator may pay manually. Public admin registration
// must not grant access to payment decisions.
async function authorize(req, res, next) {
    res.set('Cache-Control', 'no-store');
    let claims;
    try {
        const token = /^Bearer (\S+)$/.exec(req.get('authorization') || '')?.[1];
        claims = jwt.verify(token, process.env.SECRET_KEY, { algorithms: ['HS256'] });
    } catch {
        return res.sendStatus(401);
    }
    if (claims.role !== 'admin' || typeof claims.sub !== 'string' ||
        typeof claims.username !== 'string') return res.sendStatus(403);
    const operator = await paymentOperator();
    if (!operator) return res.sendStatus(503);
    if (claims.sub !== String(operator._id) || claims.username !== operator.username) return res.sendStatus(403);
    req.operator = claims.sub;
    next();
}

async function decide(id, decision, operator) {
    if (!['approve', 'reject'].includes(decision)) return null;
    return Saving.db.transaction(async session => {
        const review = await Payout.findOne({ _id: id, status: { $in: ['review', 'bankReview'] } }).session(session);
        if (!review) return null;
        const approve = decision === 'approve';
        if (approve) {
            // Serialize against other spends on exactly the originally reserved account.
            const source = await Saving.findOneAndUpdate({
                _id: review.sourceId, saving_number: review.account, membership_id: review.member
            }, { $inc: { __v: 1 } }, { session });
            if (!source) throw new Error('Account changed');
        }
        const order = await Payout.findOneAndUpdate({
            _id: id, status: review.status,
            ...(review.status === 'review' && { $expr: { $gt: ['$expiresAt', '$$NOW'] } })
        }, { $set: { status: approve ? 'approved' : 'rejected', operator },
            $currentDate: { decidedAt: true } }, { session, returnDocument: 'after' });
        if (order && approve) await postDebit(order, session);
        return order;
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
}

router.use(authorize);
router.get('/', async (req, res) => {
    await expireReviews();
    const fields = 'holder account to paise qrName status expiresAt createdAt decidedAt';
    const [pending, recent, bankPending, bankRecent] = await Promise.all([
        Payout.find({ status: 'review' }, fields).sort({ expiresAt: 1 }).lean(),
        Payout.find({ bank: { $exists: false }, status: { $in: ['approved','rejected','expired'] } }, fields)
            .sort({ createdAt: -1 }).limit(40).lean(),
        Payout.find({ status: 'bankReview' }, fields + ' bank phone').sort({ createdAt: 1 }).lean(),
        Payout.find({ bank: { $exists: true }, status: { $in: ['approved', 'rejected'] } },
            fields + ' bank').sort({ decidedAt: -1 }).limit(40).lean()
    ]);
    res.json({ pending, recent, bankPending, bankRecent, now: Date.now() });
});

router.post('/:id/:decision', async (req, res) => {
    const { id, decision } = req.params;
    if (!/^[a-f0-9]{24}$/.test(id) || !['approve','reject'].includes(decision)) return res.sendStatus(400);
    const order = await decide(id, decision, req.operator);
    if (!order) return res.status(409).json({ msg: 'Request expired or already processed.' });
    res.json({ status: order.status });
});

module.exports = { router, decide, authorize };
