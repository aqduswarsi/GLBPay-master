module.exports = function accountRecipient(Saving) {
    const counts = new Map();
    let resetAt = 0;
    return async (req, res) => {
        const accountNumber = req.body?.accountNumber;
        if (!req.cprofile?.membership_no) return res.sendStatus(401);
        if (typeof accountNumber !== 'string' || !/^[1-9]\d{0,15}$/.test(accountNumber) ||
            !Number.isSafeInteger(Number(accountNumber))) return res.sendStatus(400);

        const now = Date.now();
        if (now >= resetAt) {
            counts.clear();
            resetAt = now + 60000;
        }
        const key = String(req.cprofile.membership_no);
        if ((counts.get(key) || 0) >= 20) return res.sendStatus(429);
        counts.set(key, (counts.get(key) || 0) + 1);
        try {
            const rows = await Saving.find({ saving_number: Number(accountNumber) })
                .select('account_holder isUpiActive -_id').limit(2).lean();
            const name = rows[0]?.account_holder?.trim();
            if (rows.length !== 1 || !rows[0].isUpiActive || !name) return res.sendStatus(409);
            res.set('Cache-Control', 'no-store');
            return res.json({ accountNumber, name });
        } catch {
            return res.sendStatus(503);
        }
    };
};
