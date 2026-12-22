const { randomInt } = require('node:crypto');
const VirtualCard = require('../Models/VirtualCard');
const Saving = require('../Models/SavingModel');

const newDisplayCode = () => String(randomInt(100, 1000));

function newNumber() {
    let number;
    do {
        number = Array.from({ length: 4 }, () => randomInt(1000, 10000)).join('');
    } while (/0000|1234/.test(number));
    return number;
}

async function cardFor(account, model = VirtualCard) {
    let card = await model.findById(account._id);
    for (let attempt = 0; !card && attempt < 5; attempt++) {
        try {
            card = await model.create({ _id: account._id, number: newNumber(), displayCode: newDisplayCode(), issued: new Date() });
        } catch (error) {
            if (error.code !== 11000) throw error;
            // A concurrent request created this account's card, or the number collided.
            card = await model.findById(account._id);
        }
    }
    if (!card) throw new Error('Unable to allocate card');
    if (card.status === 'Active' && card.displayCode == null) {
        // Only the first request for an older card assigns its code.
        await model.updateOne({ _id: account._id, displayCode: null },
            { $set: { displayCode: newDisplayCode() } });
        card = await model.findById(account._id);
    }
    const month = String(card.issued.getUTCMonth() + 1).padStart(2, '0');
    return {
        id: String(account._id),
        accountLast4: String(account.saving_number).slice(-4),
        holder: account.account_holder,
        number: card.status === 'Active' ? card.number : null,
        displayCode: card.status === 'Active' ? card.displayCode : null,
        last4: card.number.slice(-4),
        status: card.status,
        issued: card.issued.toLocaleDateString('en-GB', {
            day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC'
        }),
        expiry: month + '/' + String(card.issued.getUTCFullYear() + 5).slice(-2)
    };
}

async function listCards(req, res) {
    const member = req.cprofile?.membership_no;
    if (!member) return res.status(401).json({ msg: 'Sign in to continue.' });
    res.set('Cache-Control', 'no-store');
    try {
        const accounts = await Saving.find({ membership_id: member })
            .select('_id account_holder saving_number').lean();
        await VirtualCard.init();
        const data = await Promise.all(accounts.map(account => cardFor(account)));
        return res.json({ data });
    } catch {
        return res.status(503).json({ msg: 'Unable to load cards.' });
    }
}

module.exports = { listCards, cardFor };
