const mongoose = require('mongoose');

// One internal display card per savings account. No payment credentials.
const schema = new mongoose.Schema({
    _id: { type: mongoose.Schema.Types.ObjectId, ref: 'saving', required: true },
    number: { type: String, required: true, unique: true, match: /^\d{16}$/, immutable: true },
    issued: { type: Date, required: true, immutable: true },
    status: { type: String, enum: ['Active', 'Blocked'], default: 'Active' }
});

module.exports = mongoose.model('VirtualCard', schema);
