const { brandName } = require('../config/brand');
// Decode only known ledger formats. The holdername on both postings belongs
// to the local account, so it cannot identify the other party.
module.exports = function historyDetails(entry) {
    if (entry.cashWithdrawal) return { channel: 'ledger', name: 'Cash withdrawal' };
    const credit = entry.deposit_amount > 0;
    const text = entry.deposit_by || '';
    if (!credit && text.startsWith('GLB debit only (UPI not sent): ')) {
        return { channel: 'ledger', notSent: true, name: `${brandName} debit only` };
    }
    if (!credit && text.startsWith('Other bank transfer to ')) {
        return { channel: 'otherBank', name: entry.counterpartyName || text };
    }
    const match = credit
        ? /^(UPI|Bank transfer) from (.+) \(([^()\s]+)\)$/.exec(text)
        : /^(UPI|Bank transfer) to ([^()\s]+)(?: \(From: [^()]+\))?$/.exec(text);
    if (match) {
        const bank = match[1] === 'Bank transfer';
        const address = credit ? match[3] : match[2];
        const valid = bank ? /^[1-9]\d{0,15}$/.test(address) && Number.isSafeInteger(Number(address))
            : /^[\w.-]+@[\w.-]+$/.test(address);
        if (valid) {
            const fallback = bank ? `${brandName} •••• ` + address.slice(-4) : address.split('@')[0];
            const name = entry.counterpartyName || (credit && match[2].trim()) || fallback;
            return { channel: bank ? 'bank' : 'upi', address, name };
        }
    }
    return { channel: 'ledger', name: credit ? 'Account credit' : 'Account debit' };
};
