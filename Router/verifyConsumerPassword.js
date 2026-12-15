const bcryptjs = require('bcryptjs');

module.exports = async function verifyConsumerPassword(candidate, stored) {
    if (typeof candidate !== 'string' || !candidate ||
        typeof stored !== 'string' || !stored) return false;

    if (/^\$2[aby]\$/.test(stored)) {
        return !bcryptjs.truncates(candidate) && bcryptjs.compare(candidate, stored);
    }
    // Older consumer accounts use plaintext until the next password change.
    return candidate === stored;
};
