const mongoose = require('mongoose');

// One internal display card per savings account. No payment credentials.
const schema = new mongoose.Schema({
    _id: { type: mongoose.Schema.Types.ObjectId, ref: 'saving', required: true },
    number: { type: String, required: true, unique: true, match: /^\d{16}$/, immutable: true },
    // Random UI value for virtual cards only. Never store issuer CVVs here.
    displayCode: { type: String, match: /^[1-9]\d{2}$/ },
    issued: { type: Date, required: true, immutable: true },
    status: { type: String, enum: ['Active', 'Blocked'], default: 'Active' }
});

module.exports = mongoose.model('VirtualCard', schema);
