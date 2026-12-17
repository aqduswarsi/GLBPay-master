const bcrypt = require('bcryptjs');

const isPin = value => typeof value === 'string' && /^\d{4}$/.test(value);

// Share the attempt budget across all PIN checks for this account on this server.
const attempts = new Map();
const windowMs = 15 * 60 * 1000;
setInterval(() => {
    for (const [key, entry] of attempts) {
        if (entry.until <= Date.now()) attempts.delete(key);
    }
}, windowMs).unref();

async function verifyPin(account, pin, res, failureStatus = 401) {
    const key = String(account._id);
    let entry = attempts.get(key);
    if (!entry || entry.until <= Date.now()) {
        entry = { count: 0, until: Date.now() + windowMs };
        attempts.set(key, entry);
    }
    if (entry.count >= 5) {
        res.status(429).json({ msg: 'Too many PIN attempts. Try again in 15 minutes.' });
        return false;
    }
    entry.count++;
    const stored = account.upiPin;
    // Accounts activated before hashing was introduced still have four digits.
    const valid = isPin(pin) && stored && (isPin(stored)
        ? stored === pin : await bcrypt.compare(pin, stored));
    if (!valid) {
        res.status(failureStatus).json({ msg: 'Invalid UPI PIN !' });
        return false;
    }
    if (attempts.get(key) === entry) attempts.delete(key);
    return true;
}

module.exports = { isPin, verifyPin };
