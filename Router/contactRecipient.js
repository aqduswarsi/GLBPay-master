// Match the unsuffixed address created by activate-upi. Never guess a secondary account.
module.exports = function contactRecipient(Saving) {
    const counts = new Map();
    let resetAt = 0;
    return async (req, res) => {
        if (!req.cprofile?.membership_no) return res.sendStatus(401);
        res.set('Cache-Control', 'no-store');
        const phone = req.body?.phone;
        if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) return res.sendStatus(400);
        const now = Date.now();
        if (now >= resetAt) {
            counts.clear();
            resetAt = now + 60000;
        }
        const key = String(req.cprofile.membership_no);
        if ((counts.get(key) || 0) >= 20) return res.sendStatus(429);
        counts.set(key, (counts.get(key) || 0) + 1);
        const ids = [phone, '91' + phone, '0' + phone].map(n => n + '@glbpay');
        try {
            const rows = await Saving.find({ upiIds: { $in: ids } })
                .select('upiIds isUpiActive account_holder').limit(2).lean();
            if (!rows.length) return res.json({ kind: 'external' });
            const matches = ids.filter(id => rows[0].upiIds.includes(id));
            const name = rows[0].account_holder?.trim();
            if (rows.length !== 1 || matches.length !== 1 || !rows[0].isUpiActive || !name) {
                return res.sendStatus(409);
            }
            return res.json({ kind: 'glb', upiId: matches[0], name });
        } catch {
            return res.sendStatus(503);
        }
    };
};
