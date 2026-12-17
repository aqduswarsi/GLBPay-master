const { isPin, verifyPin } = require('./verifyPin');
const verifyConsumerPassword = require('./verifyConsumerPassword');
const bcryptjs = require('bcryptjs');
const express = require('express');
const AppRouter = express.Router();
const fetchProfileConsumer = require('../Middlewares/ConsumerProfileChecker');
const SavingModel = require('../Models/SavingModel');
const newRenuwalSavingModel = require('../Models/RenuwalSaving');
const LinkBankModel = require('../Models/LinkBankModel');

// 1. Consumer Profile
AppRouter.get('/consumer-profile', fetchProfileConsumer, async (req, res) => {
    try {
        const data = req.cprofile;
        return res.status(200).json({ msg: "Hello app api", data: data });
    } catch (error) {
        console.error(`Error from fetching consumer profile ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 2. Account Balance (Sirf Total Deposited)
AppRouter.post('/account-balance', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber, upiPin } = req.body;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }
        if (!upiPin) {
            return res.status(400).json({ msg: "UPI PIN is required !" });
        }

        const account = await SavingModel.findOne({
            saving_number: accountNumber,
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        if (!account.isUpiActive) {
            return res.status(400).json({ msg: "UPI is not activated for this account ! Please activate UPI first." });
        }

        if (!await verifyPin(account, upiPin, res)) return;

        const renewals = await newRenuwalSavingModel.find({ accountno: account.saving_number });
        const total_deposited = renewals.reduce((sum, r) => sum + Number(r.deposit_amount), 0);

        return res.status(200).json({
            msg: "Account balance fetched successfully !",
            data: {
                saving_number: account.saving_number,
                account_holder: account.account_holder,
                branch: account.branch,
                phone: account.phone,
                upiIds: account.upiIds || [],
                balance: total_deposited
            }
        });

    } catch (error) {
        console.error(`Error from fetching account balance ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 3. Transaction History (Specific Account)
AppRouter.post('/transactions', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber, upiPin } = req.body;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }
        if (!upiPin) {
            return res.status(400).json({ msg: "UPI PIN is required !" });
        }

        // ✅ Find the specific account
        const account = await SavingModel.findOne({
            saving_number: accountNumber,
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        // ✅ Check if UPI is active
        if (!account.isUpiActive) {
            return res.status(400).json({ msg: "UPI is not activated for this account ! Please activate UPI first." });
        }

        // ✅ Verify UPI PIN
        if (!await verifyPin(account, upiPin, res)) return;

        // ✅ Get transactions for this specific account
        const transactions = await newRenuwalSavingModel
            .find({ accountno: account.saving_number })
            .sort({ createdAt: -1 });

        // ✅ Calculate balance info
        const total_deposited = transactions.reduce((sum, t) => sum + Number(t.deposit_amount), 0);
        const total_credits = transactions.filter(t => t.deposit_amount > 0).reduce((sum, t) => sum + Number(t.deposit_amount), 0);
        const total_debits = transactions.filter(t => t.deposit_amount < 0).reduce((sum, t) => sum + Math.abs(Number(t.deposit_amount)), 0);

        return res.status(200).json({
            msg: "Transaction history fetched successfully !",
            data: {
                account: {
                    saving_number: account.saving_number,
                    account_holder: account.account_holder,
                    branch: account.branch,
                    phone: account.phone
                },
                summary: {
                    total_transactions: transactions.length,
                    total_credits: total_credits,
                    total_debits: total_debits,
                    closing_balance: total_deposited
                },
                transactions: transactions.map(t => ({
                    id: t._id,
                    date: t.createdAt,
                    accountno: t.accountno,
                    holdername: t.holdername,
                    amount: Math.abs(Number(t.deposit_amount)),
                    type: t.deposit_amount > 0 ? 'CREDIT' : 'DEBIT',
                    description: t.deposit_by || 'Transaction',
                    balance: null // Running balance calculate karna hai toh alag se
                }))
            }
        });

    } catch (error) {
        console.error(`Error from fetching transactions ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 4. Mini Statement (Specific Account - Last 10 Transactions)
AppRouter.post('/mini-statement', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber, upiPin } = req.body;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }
        if (!upiPin) {
            return res.status(400).json({ msg: "UPI PIN is required !" });
        }

        // ✅ Find the specific account
        const account = await SavingModel.findOne({
            saving_number: accountNumber,
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        // ✅ Check if UPI is active
        if (!account.isUpiActive) {
            return res.status(400).json({ msg: "UPI is not activated for this account ! Please activate UPI first." });
        }

        // ✅ Verify UPI PIN
        if (!await verifyPin(account, upiPin, res)) return;

        // ✅ Get last 10 transactions for this specific account
        const miniStatement = await newRenuwalSavingModel
            .find({ accountno: account.saving_number })
            .sort({ createdAt: -1 })
            .limit(10);

        // ✅ Calculate current balance
        const allTransactions = await newRenuwalSavingModel
            .find({ accountno: account.saving_number })
            .sort({ createdAt: 1 });

        let runningBalance = 0;
        const balanceMap = {};
        allTransactions.forEach(t => {
            runningBalance += Number(t.deposit_amount);
            balanceMap[t._id.toString()] = runningBalance;
        });

        // ✅ Format mini statement with running balance
        const formattedStatement = miniStatement.map(t => ({
            id: t._id,
            date: t.createdAt,
            accountno: t.accountno,
            holdername: t.holdername,
            amount: Math.abs(Number(t.deposit_amount)),
            type: t.deposit_amount > 0 ? 'CREDIT' : 'DEBIT',
            description: t.deposit_by || 'Transaction',
            balance: balanceMap[t._id.toString()] || null
        }));

        // ✅ Calculate summary
        const totalCredits = miniStatement.filter(t => t.deposit_amount > 0).reduce((sum, t) => sum + Number(t.deposit_amount), 0);
        const totalDebits = miniStatement.filter(t => t.deposit_amount < 0).reduce((sum, t) => sum + Math.abs(Number(t.deposit_amount)), 0);

        return res.status(200).json({
            msg: "Mini statement fetched successfully !",
            data: {
                account: {
                    saving_number: account.saving_number,
                    account_holder: account.account_holder,
                    branch: account.branch,
                    phone: account.phone,
                    upiIds: account.upiIds || []
                },
                summary: {
                    total_transactions: miniStatement.length,
                    total_credits: totalCredits,
                    total_debits: totalDebits,
                    closing_balance: runningBalance
                },
                transactions: formattedStatement
            }
        });

    } catch (error) {
        console.error(`Error from fetching mini statement ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 5. Change Password (Consumer Login Password)
AppRouter.put('/change-password', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { old_password, new_password } = req.body || {};
        if (typeof old_password !== 'string' || !old_password ||
            typeof new_password !== 'string' || !new_password.trim()) {
            return res.status(400).json({ msg: "Current and new passwords are required." });
        }
        if (new_password !== new_password.trim()) {
            return res.status(400).json({ msg: "Remove leading or trailing spaces." });
        }
        if (Buffer.byteLength(new_password, 'utf8') > 72) {
            return res.status(400).json({ msg: "New password exceeds the 72-byte limit." });
        }

        // Keep passwords out of req.cprofile and the public profile response.
        const ConsumerModel = require('../Models/ConsumerModel');
        const account = await ConsumerModel.findById(consumer._id).select('password');
        if (!account || !await verifyConsumerPassword(old_password, account.password)) {
            return res.status(400).json({ msg: "Current password is incorrect." });
        }
        if (await verifyConsumerPassword(new_password, account.password)) {
            return res.status(400).json({ msg: "Choose a different new password." });
        }

        const password = await bcryptjs.hash(new_password, 10);
        const updated = await ConsumerModel.findOneAndUpdate(
            { _id: consumer._id, password: account.password },
            { $set: { password } }
        );
        if (!updated) {
            return res.status(409).json({ msg: "Password already changed. Please log in again." });
        }

        return res.status(200).json({ msg: "Password changed successfully !" });

    } catch (error) {
        console.error("Password update failed");
        return res.status(500).json({ msg: "Server Error" });
    }
});

// 6. Passbook (Specific Account - All Transactions with Running Balance)
AppRouter.post('/passbook', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber, upiPin } = req.body;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }
        if (!upiPin) {
            return res.status(400).json({ msg: "UPI PIN is required !" });
        }

        // ✅ Find the specific account
        const account = await SavingModel.findOne({
            saving_number: accountNumber,
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        // ✅ Check if UPI is active
        if (!account.isUpiActive) {
            return res.status(400).json({ msg: "UPI is not activated for this account ! Please activate UPI first." });
        }

        // ✅ Verify UPI PIN
        if (!await verifyPin(account, upiPin, res)) return;

        // ✅ Get all transactions for this account (oldest first)
        const allTransactions = await newRenuwalSavingModel
            .find({ accountno: account.saving_number })
            .sort({ createdAt: 1 });

        // ✅ Build passbook with running balance
        let running_balance = 0;
        const passbook = allTransactions.map(txn => {
            const amount = Number(txn.deposit_amount);
            running_balance += amount;

            // Determine transaction type
            let type = 'CREDIT';
            let description = txn.deposit_by || 'Transaction';
            let credit = 0;
            let debit = 0;

            if (amount > 0) {
                credit = amount;
                type = 'CREDIT';
            } else if (amount < 0) {
                debit = Math.abs(amount);
                type = 'DEBIT';
                description = txn.deposit_by || 'Withdrawal';
            }

            return {
                date: txn.createdAt,
                accountno: txn.accountno,
                holdername: txn.holdername || account.account_holder,
                description: description,
                type: type,
                credit: credit,
                debit: debit,
                balance: running_balance,
                reference_id: txn._id
            };
        });

        // ✅ Calculate summary
        const totalCredits = allTransactions.filter(t => t.deposit_amount > 0).reduce((sum, t) => sum + Number(t.deposit_amount), 0);
        const totalDebits = allTransactions.filter(t => t.deposit_amount < 0).reduce((sum, t) => sum + Math.abs(Number(t.deposit_amount)), 0);

        return res.status(200).json({
            msg: "Passbook fetched successfully !",
            data: {
                account: {
                    saving_number: account.saving_number,
                    account_holder: account.account_holder,
                    branch: account.branch,
                    phone: account.phone,
                    opening_date: account.opening_date,
                    initital_d: account.initital_d,
                    minimum_d: account.minimum_d,
                    interest: account.interest,
                    upiIds: account.upiIds || []
                },
                summary: {
                    total_entries: passbook.length,
                    total_credits: totalCredits,
                    total_debits: totalDebits,
                    opening_balance: 0,
                    closing_balance: running_balance
                },
                passbook: passbook
            }
        });

    } catch (error) {
        console.error(`Error from fetching passbook ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 7. My Account Details (Specific Account with UPI PIN)
AppRouter.post('/my-account-details', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber, upiPin } = req.body;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }
        if (!upiPin) {
            return res.status(400).json({ msg: "UPI PIN is required !" });
        }

        // ✅ Find the specific account
        const account = await SavingModel.findOne({
            saving_number: accountNumber,
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        // ✅ Check if UPI is active
        if (!account.isUpiActive) {
            return res.status(400).json({ msg: "UPI is not activated for this account ! Please activate UPI first." });
        }

        // ✅ Verify UPI PIN
        if (!await verifyPin(account, upiPin, res)) return;

        // ✅ Get balance for this account
        const renewals = await newRenuwalSavingModel.find({ accountno: account.saving_number });
        const total_deposited = renewals.reduce((sum, r) => sum + Number(r.deposit_amount), 0);
        const renewalCount = renewals.length;

        // ✅ Get recent transactions (last 5)
        const recentTransactions = await newRenuwalSavingModel
            .find({ accountno: account.saving_number })
            .sort({ createdAt: -1 })
            .limit(5);

        return res.status(200).json({
            msg: "Account details fetched successfully !",
            data: {
                consumer: {
                    name: consumer.name,
                    membership_no: consumer.membership_no,
                    phone: consumer.phone,
                    email: consumer.email,
                    photo: consumer.photo
                },
                account: {
                    saving_number: account.saving_number,
                    account_holder: account.account_holder,
                    father_husband: account.father_husband,
                    dob: account.dob,
                    gender: account.gender,
                    merital: account.merital,
                    occupation: account.occupation,
                    branch: account.branch,
                    phone: account.phone,
                    email: account.email,
                    city: account.city,
                    state: account.state,
                    pincode: account.pincode,
                    address: account.address,
                    opening_date: account.opening_date,
                    initital_d: account.initital_d,
                    minimum_d: account.minimum_d,
                    interest: account.interest,
                    nominee_name: account.nominee_name,
                    relation: account.relation,
                    n_dob: account.n_dob,
                    n_contact: account.n_contact,
                    a_name: account.a_name,
                    a_code: account.a_code,
                    upiIds: account.upiIds || [],
                    isUpiActive: account.isUpiActive,
                    balance: total_deposited,
                    renewal_count: renewalCount
                },
                recent_transactions: recentTransactions.map(t => ({
                    id: t._id,
                    date: t.createdAt,
                    amount: Math.abs(Number(t.deposit_amount)),
                    type: t.deposit_amount > 0 ? 'CREDIT' : 'DEBIT',
                    description: t.deposit_by || 'Transaction'
                }))
            }
        });

    } catch (error) {
        console.error(`Error from fetching account details ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 8. Activate UPI for a specific account (Generate 3 UPI IDs)
AppRouter.post('/activate-upi', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber, upiPin, confirmPin } = req.body;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }
        if (!upiPin || !confirmPin) {
            return res.status(400).json({ msg: "UPI PIN and Confirm PIN are required !" });
        }
        if (!isPin(upiPin)) {
            return res.status(400).json({ msg: "UPI PIN must be exactly 4 digits !" });
        }
        if (upiPin !== confirmPin) {
            return res.status(400).json({ msg: "UPI PIN and Confirm PIN do not match !" });
        }

        // ✅ Find the account
        const account = await SavingModel.findOne({
            saving_number: accountNumber,
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        // ✅ Check if UPI is already active
        if (account.isUpiActive) {
            return res.status(400).json({ msg: "UPI is already active for this account !" });
        }

        // ✅ Generate 3 UPI IDs for this account
        const cleanPhone = consumer.phone.replace(/[^0-9]/g, '');

        // Find the next available counter
        const allAccounts = await SavingModel.find({ membership_id: consumer.membership_no });
        let maxCounter = 0;
        allAccounts.forEach(acc => {
            if (acc.upiIds && acc.upiIds.length > 0) {
                acc.upiIds.forEach(id => {
                    const match = id.match(/-(\d+)@/);
                    if (match) {
                        const num = parseInt(match[1]);
                        if (num > maxCounter) maxCounter = num;
                    }
                });
            }
        });

        let counter = maxCounter + 1;
        const upiIds = [];

        // Primary UPI ID
        if (counter === 1) {
            upiIds.push(`${cleanPhone}@glbpay`);
        } else {
            upiIds.push(`${cleanPhone}-${counter}@glbpay`);
            counter++;
        }

        // Secondary 1
        upiIds.push(`${cleanPhone}-${counter}@glbpay`);
        counter++;

        // Secondary 2
        upiIds.push(`${cleanPhone}-${counter}@glbpay`);

        // ✅ Update account with UPI IDs and PIN
        account.upiIds = upiIds;
        account.upiPin = await bcryptjs.hash(upiPin, 10);
        account.isUpiActive = true;
        await account.save();

        return res.status(200).json({
            msg: "UPI activated successfully for this account !",
            data: {
                saving_number: account.saving_number,
                account_holder: account.account_holder,
                upiIds: upiIds,
                isUpiActive: true,
                upiPinSet: true
            }
        });

    } catch (error) {
        console.error(`Error from activating UPI: ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 9. Get Account UPI Details
AppRouter.get('/get-account-upi/:accountNumber', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber } = req.params;

        if (!accountNumber) {
            return res.status(400).json({ msg: "Account number is required !" });
        }

        // ✅ Find the account
        const account = await SavingModel.findOne({
            saving_number: parseInt(accountNumber),
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found for this consumer !" });
        }

        return res.status(200).json({
            msg: "Account UPI details fetched successfully !",
            data: {
                saving_number: account.saving_number,
                account_holder: account.account_holder,
                upiIds: account.upiIds || [],
                isUpiActive: account.isUpiActive || false,
                hasUpiPin: account.upiPin ? true : false
            }
        });

    } catch (error) {
        console.error(`Error from fetching account UPI details: ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});


// 11. Bank Transfer (Account to Account + UPI PIN Required)
AppRouter.post('/bank-transfer', fetchProfileConsumer, async (req, res) => {
    try {
        const sender = req.cprofile;
        if (!sender) return res.status(401).json({ msg: "Unauthorized access" });

        const { senderAccountNumber, receiverAccountNumber, amount, upiPin, note } = req.body;

        if (!senderAccountNumber || !receiverAccountNumber || !amount || amount <= 0 || !upiPin) {
            return res.status(400).json({ msg: "All fields are required !" });
        }

        const senderAccount = await SavingModel.findOne({
            saving_number: senderAccountNumber,
            membership_id: sender.membership_no
        }).select('+upiPin');

        if (!senderAccount) return res.status(404).json({ msg: "Sender account not found !" });
        if (!senderAccount.isUpiActive) return res.status(400).json({ msg: "Sender UPI not active !" });
        if (!await verifyPin(senderAccount, upiPin, res)) return;

        const allDeposits = await newRenuwalSavingModel.find({ accountno: senderAccount.saving_number });
        const senderBalance = allDeposits.reduce((sum, r) => sum + Number(r.deposit_amount), 0);

        if (senderBalance < amount) return res.status(400).json({ msg: "Insufficient balance !" });
        if (String(senderAccountNumber) === String(receiverAccountNumber)) {
            return res.status(400).json({ msg: "Cannot transfer to your own account !" });
        }

        // ✅ Sender debit
        const debitEntry = new newRenuwalSavingModel({
            accountno: senderAccount.saving_number,
            holdername: sender.name,
            phone: sender.phone,
            branch: senderAccount.branch,
            deposit_amount: -amount,
            deposit_by: `Bank transfer to ${receiverAccountNumber}`
        });
        await debitEntry.save();

        // ✅ Receiver credit (if account exists)
        const receiverAccount = await SavingModel.findOne({ saving_number: receiverAccountNumber });
        if (receiverAccount && receiverAccount.isUpiActive) {
            const ConsumerModel = require('../Models/ConsumerModel');
            const receiverConsumer = await ConsumerModel.findOne({ membership_no: receiverAccount.membership_id });

            if (receiverConsumer) {
                const creditEntry = new newRenuwalSavingModel({
                    accountno: receiverAccount.saving_number,
                    holdername: receiverConsumer.name,
                    phone: receiverConsumer.phone,
                    branch: receiverAccount.branch,
                    deposit_amount: amount,
                    deposit_by: `Bank transfer from ${sender.name} (${senderAccountNumber})`
                });
                await creditEntry.save();
            }
        }

        return res.status(200).json({
            msg: "Bank transfer completed successfully !",
            transaction: {
                from: {
                    name: sender.name,
                    account: senderAccount.saving_number
                },
                to: {
                    account: receiverAccountNumber,
                    status: receiverAccount && receiverAccount.isUpiActive ? "completed" : "completed"
                },
                amount: amount,
                note: note || "N/A",
                timestamp: new Date().toISOString(),
                transactionId: debitEntry._id
            }
        });

    } catch (error) {
        console.error(`Error from bank transfer: ${error}`);
        return res.status(500).json({ msg: "Server Error", error: error.message });
    }
});

// 12. Get All UPI IDs
AppRouter.get('/my-upi-ids', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;

        return res.status(200).json({
            msg: "UPI IDs fetched successfully !",
            primaryUpiId: consumer.upiId || `${consumer.phone.replace(/[^0-9]/g, '')}@glbpay`,
            secondaryUpiIds: consumer.secondaryUpiIds || []
        });

    } catch (error) {
        console.error(`Error from fetching UPI IDs: ${error}`);
        return res.status(500).json({ msg: "Server Error" });
    }
});

// 13. Delete Secondary UPI ID
AppRouter.delete('/delete-secondary-upi', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        const { upiId } = req.body;

        if (!upiId) return res.status(400).json({ msg: "UPI ID is required !" });

        const primaryUpiId = consumer.upiId || `${consumer.phone.replace(/[^0-9]/g, '')}@glbpay`;
        if (upiId === primaryUpiId) {
            return res.status(400).json({ msg: "Cannot delete primary UPI ID ! You can only delete secondary UPI IDs." });
        }

        if (!consumer.secondaryUpiIds.includes(upiId)) {
            return res.status(404).json({ msg: "UPI ID not found in secondary list !" });
        }

        const ConsumerModel = require('../Models/ConsumerModel');
        await ConsumerModel.findByIdAndUpdate(consumer._id, {
            $pull: { secondaryUpiIds: upiId }
        });

        return res.status(200).json({
            msg: "Secondary UPI ID deleted successfully !",
            deletedUpiId: upiId
        });

    } catch (error) {
        console.error(`Error from deleting secondary UPI: ${error}`);
        return res.status(500).json({ msg: "Server Error" });
    }
});

// 14. Fetch all active upi ids date show 

AppRouter.get('/get-all-active-upi', fetchProfileConsumer, async (req, res) => {
    try {
        const active_upi_data = req.cprofile.membership_no;
        const get_active_upi_q = await SavingModel.find({ membership_id: active_upi_data, isUpiActive: true }).select("-upiPin");

        if (get_active_upi_q.length === 0) {
            return res.status(404).json({
                msg: "No Active UPI Available"
            });
        }

        return res.status(200).json({ msg: "Data fetched duccessfully !", data: get_active_upi_q });
    } catch (error) {
        console.error(`Error from fetching the upi ids and error is the ${error}`)
    }
})

//  15.  get all in actuve upi details 
AppRouter.get('/get-all-inactive-upi', fetchProfileConsumer, async (req, res) => {
    try {
        const getConsumer_data_inactive = req.cprofile.membership_no;

        //fetch all inactive users saving accvount details thats upi is not created 

        const get_inactive_upi = await SavingModel.find({ membership_id: getConsumer_data_inactive, isUpiActive: !true }).select("-upiPin")

        if (get_inactive_upi.length === 0) {
            return res.status(404).json({
                msg: "No Inactive UPI Available"
            });
        }

        return res.status(200).json({ msg: "Data fetched duccessfully !", data: get_inactive_upi });
    } catch (error) {
        console.error(`Error from fetch all inactive upi details dat and eror is the ${error}`)
    }
})

//upi transfer api
AppRouter.post('/upi-transfer', fetchProfileConsumer, async (req, res) => {
    try {
        const sender = req.cprofile;

        if (!sender) {
            return res.status(401).json({ msg: "Unauthorized access" });
        }

        const { senderUpiId, receiverUpiId, amount, upiPin, note } = req.body;

        if (!senderUpiId || !receiverUpiId || !amount || amount <= 0 || !upiPin) {
            return res.status(400).json({ msg: "All fields are required !" });
        }

        // ==========================
        // 1. Sender Verification
        // ==========================
        const senderAccount = await SavingModel.findOne({
            upiIds: { $in: [senderUpiId] },
            membership_id: sender.membership_no
        }).select('+upiPin');

        if (!senderAccount) {
            return res.status(404).json({ msg: "Sender UPI ID not found !" });
        }

        if (!senderAccount.isUpiActive) {
            return res.status(400).json({ msg: "Sender UPI is not active !" });
        }

        if (!await verifyPin(senderAccount, upiPin, res)) return;

        // ==========================
        // 2. Sender Balance Check
        // ==========================
        const allDeposits = await newRenuwalSavingModel.find({
            accountno: senderAccount.saving_number
        });

        const senderBalance = allDeposits.reduce(
            (sum, item) => sum + Number(item.deposit_amount),
            0
        );

        const minimumBalance = Number(senderAccount.minimum_d) || 0;
        const availableBalance = Math.max(0, senderBalance - minimumBalance);

        if (availableBalance < Number(amount)) {
            return res.status(400).json({
                msg: `Insufficient balance ! Available: ₹${availableBalance}`
            });
        }

        // ==========================
        // 3. Debit Sender
        // ==========================
        const debitEntry = new newRenuwalSavingModel({
            accountno: senderAccount.saving_number,
            holdername: sender.name,
            phone: sender.phone,
            branch: senderAccount.branch,
            deposit_amount: -Number(amount),
            deposit_by: `UPI to ${receiverUpiId}`
        });

        await debitEntry.save();

        // ==========================
        // 4. Credit Receiver
        // ==========================
        const ConsumerModel = require("../Models/ConsumerModel");

        const receiverAccount = await SavingModel.findOne({
            upiIds: { $in: [receiverUpiId] }
        });

        let receiverStatus = "completed";

        if (receiverAccount && receiverAccount.isUpiActive) {
            // Inside Bank (GLBPay user)
            const receiverConsumer = await ConsumerModel.findOne({
                membership_no: receiverAccount.membership_id
            });

            const creditEntry = new newRenuwalSavingModel({
                accountno: receiverAccount.saving_number,
                holdername: receiverConsumer
                    ? receiverConsumer.name
                    : receiverUpiId.split("@")[0],
                phone: receiverConsumer
                    ? receiverConsumer.phone
                    : "NA",
                branch: receiverAccount.branch || "NA",
                deposit_amount: Number(amount),
                deposit_by: `UPI from ${sender.name} (${senderUpiId})`
            });

            await creditEntry.save();

        } else {
            // Outside GLBPay User
            const receiverUsername = receiverUpiId.split("@")[0];
            
            // Username me se string ko number me parse kar rahe hain
            const parsedAccountNo = parseInt(receiverUsername, 10);
            
            // Agar parse hue number valid hain to wo, varna default 0 safe-side ke liye
            const safeAccountNo = !isNaN(parsedAccountNo) ? parsedAccountNo : 0;

            const creditEntry = new newRenuwalSavingModel({
                accountno: safeAccountNo, // ✅ Fixed: Ab Mongoose cast error nahi dega
                holdername: receiverUsername,
                phone: "NA",
                branch: "NA",
                deposit_amount: Number(amount),
                deposit_by: `UPI to ${receiverUpiId} (From: ${sender.name} - ${senderUpiId})`
            });

            await creditEntry.save();

            receiverStatus = "outside_bank";
        }

        // ==========================
        // 5. Success Response
        // ==========================
        return res.status(200).json({
            msg: "UPI transfer completed successfully!",
            transaction: {
                from: {
                    name: sender.name,
                    account: senderAccount.saving_number,
                    upiId: senderUpiId
                },
                to: {
                    upiId: receiverUpiId,
                    status: receiverStatus
                },
                amount: Number(amount),
                note: note || "N/A",
                timestamp: new Date().toISOString(),
                transactionId: debitEntry._id
            }
        });

    } catch (error) {
        console.error("Error from UPI transfer:", error);

        return res.status(500).json({
            msg: "Server Error",
            error: error.message
        });
    }
});


// 14. Get UPI ID by Account Number
AppRouter.get('/get-primary-upi/:accountNumber', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized access" });

        const { accountNumber } = req.params;

        const account = await SavingModel.findOne({
            saving_number: parseInt(accountNumber),
            membership_id: consumer.membership_no
        }).select('+upiPin');

        if (!account) {
            return res.status(404).json({ msg: "Account not found !" });
        }

        if (!account.isUpiActive) {
            return res.status(400).json({ msg: "UPI not active for this account !" });
        }

        return res.status(200).json({
            upiId: account.upiIds?.[0] || null
        });

    } catch (error) {
        console.error(`Error: ${error}`);
        return res.status(500).json({ msg: "Server Error" });
    }
});


AppRouter.put('/change-mpin', fetchProfileConsumer, async (req, res) => {
    try {
        const { accountNumber, oldPin, newPin, confirmPin } = req.body || {};
        if (!Number.isSafeInteger(accountNumber) || accountNumber <= 0) {
            return res.status(400).json({ msg: 'Select a valid account.' });
        }
        if (!isPin(oldPin) || !isPin(newPin) || newPin !== confirmPin) {
            return res.status(400).json({ msg: 'Enter four-digit PINs and confirm the new PIN.' });
        }
        if (oldPin === newPin) {
            return res.status(400).json({ msg: 'Choose a different MPIN.' });
        }
        const filter = {
            saving_number: accountNumber,
            membership_id: req.cprofile.membership_no,
            isUpiActive: true
        };
        const account = await SavingModel.findOne(filter).select('+upiPin');
        if (!account?.upiPin) {
            return res.status(404).json({ msg: 'Active account with MPIN not found.' });
        }
        if (!await verifyPin(account, oldPin, res, 400)) return;

        const result = await SavingModel.updateOne(
            { ...filter, _id: account._id, upiPin: account.upiPin },
            { $set: { upiPin: await bcryptjs.hash(newPin, 10) } }
        );
        if (!result.modifiedCount) {
            return res.status(409).json({ msg: 'Account changed. Please try again.' });
        }
        return res.status(200).json({ msg: 'MPIN changed successfully.' });
    } catch {
        return res.status(500).json({ msg: 'Could not change MPIN.' });
    }
});

//16. Recent 12 Transactions
AppRouter.get('/recent-txn', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const accounts = await SavingModel.find({ membership_id: consumer.membership_no });
        if (!accounts.length) return res.status(404).json({ msg: "No accounts found" });

        const accNos = accounts.map(a => a.saving_number);

        const txns = await newRenuwalSavingModel
            .find({ accountno: { $in: accNos } })
            .sort({ createdAt: -1 })
            .limit(12);

        if (!txns.length) return res.status(404).json({ msg: "No transactions" });

        const data = txns.map(t => {
            const isCredit = t.deposit_amount > 0;
            const amount = Math.abs(Number(t.deposit_amount));
            
            let otherPartyName = '';
            
            if (isCredit) {
                // CREDIT: paisa aaya, holdername mein sender ka naam hai
                otherPartyName = t.holdername || 'Unknown';
            } else {
                // DEBIT: paisa gaya, deposit_by se receiver ka naam nikalo
                if (t.deposit_by) {
                    // Try to extract from "UPI to xxx@..."
                    const upiMatch = t.deposit_by.match(/UPI to ([^@]+)@/);
                    if (upiMatch) {
                        otherPartyName = upiMatch[1];
                    } else {
                        // Agar UPI format nahi hai toh holdername use karo
                        otherPartyName = t.holdername || 'Unknown';
                    }
                } else {
                    otherPartyName = 'Unknown';
                }
            }

            return {
                id: t._id,
                date: t.createdAt,
                account: t.accountno,
                name: otherPartyName,
                amount: amount,
                type: isCredit ? 'CREDIT' : 'DEBIT',
                desc: isCredit ? `${otherPartyName} Send ti ` : `${otherPartyName} `,
                transactionType: isCredit ? 'Received' : 'Sent'
            };
        });

        res.json({ 
            msg: "Recent transactions", 
            total: data.length, 
            data 
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: "Server Error" });
    }
});


//17. All Transactions by Consumer (Logged-in Consumer)
AppRouter.get('/all-txn', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const accounts = await SavingModel.find({ membership_id: consumer.membership_no });
        if (!accounts.length) return res.status(404).json({ msg: "No accounts found" });

        const accNos = accounts.map(a => a.saving_number);

        const txns = await newRenuwalSavingModel
            .find({ accountno: { $in: accNos } })
            .sort({ createdAt: -1 });

        if (!txns.length) return res.status(404).json({ msg: "No transactions" });

        const data = txns.map(t => {
            const isCredit = t.deposit_amount > 0;
            const amount = Math.abs(Number(t.deposit_amount));
            
            let otherPartyName = '';
            
            if (isCredit) {
                // CREDIT: paisa aaya, holdername mein sender ka naam hai
                otherPartyName = t.holdername || 'Unknown';
            } else {
                // DEBIT: paisa gaya, deposit_by se receiver ka naam nikalo
                if (t.deposit_by) {
                    // Try to extract from "UPI to xxx@..."
                    const upiMatch = t.deposit_by.match(/UPI to ([^@]+)@/);
                    if (upiMatch) {
                        otherPartyName = upiMatch[1];
                    } else {
                        // Agar UPI format nahi hai toh holdername use karo
                        otherPartyName = t.holdername || 'Unknown';
                    }
                } else {
                    otherPartyName = 'Unknown';
                }
            }

            return {
                id: t._id,
                date: t.createdAt,
                account: t.accountno,
                name: otherPartyName,
                amount: amount,
                type: isCredit ? 'CREDIT' : 'DEBIT',
                desc: isCredit ? `${otherPartyName} ne bheje` : `${otherPartyName} ko bheje`,
                transactionType: isCredit ? 'Received' : 'Sent'
            };
        });

        res.json({ 
            msg: "All transactions", 
            total: data.length, 
            data 
        });

    } catch (error) {
        console.error(`Error from all transactions: ${error}`);
        res.status(500).json({ msg: "Server Error" });
    }
});


// 1. Add Bank
AppRouter.post('/link-bank', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const { bank_name, account_no, ifsc_code, branch, holder_name } = req.body;

        if (!bank_name || !account_no || !ifsc_code || !branch || !holder_name) {
            return res.status(400).json({ msg: "All fields are required (including holder_name)" });
        }

        // ✅ Check if SAME USER has SAME BANK + SAME ACCOUNT
        const existing = await LinkBankModel.findOne({
            consumer_id: String(consumer.membership_no),
            bank_name: bank_name,          // 🟢 Bank name bhi match karo
            account_no: account_no
        });

        if (existing) {
            return res.status(400).json({ 
                msg: `This account number (${account_no}) is already linked with ${bank_name} for your profile` 
            });
        }

        const newBank = new LinkBankModel({
            consumer_id: String(consumer.membership_no),
            bank_name,
            account_no,
            ifsc_code,
            branch,
            holder_name
        });

        await newBank.save();

        res.status(201).json({
            msg: "Bank linked successfully",
            data: newBank
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: "Server Error" });
    }
});

// 2. Get All Banks
AppRouter.get('/link-bank/all', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const banks = await LinkBankModel.find({ 
            consumer_id: String(consumer.membership_no) 
        }).sort({ createdAt: -1 });

        res.json({
            msg: "All linked banks",
            total: banks.length,
            data: banks
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: "Server Error" });
    }
});

// 3. Get Single Bank
AppRouter.get('/link-bank/bank/:id', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const bank = await LinkBankModel.findById(req.params.id);

        if (!bank) {
            return res.status(404).json({ msg: "Bank not found" });
        }

        // ✅ Type-safe comparison
        if (String(bank.consumer_id) !== String(consumer.membership_no)) {
            return res.status(403).json({ msg: "Unauthorized access" });
        }

        res.json({
            msg: "Bank details",
            data: bank
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: "Server Error" });
    }
});

// 4. Update Bank
AppRouter.put('/link-bank/bank/:id', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const { bank_name, account_no, ifsc_code, branch, folder_name } = req.body;

        const bank = await LinkBankModel.findById(req.params.id);

        if (!bank) {
            return res.status(404).json({ msg: "Bank not found" });
        }

        // ✅ Type-safe comparison
        if (String(bank.consumer_id) !== String(consumer.membership_no)) {
            return res.status(403).json({ msg: "Unauthorized access" });
        }

        bank.bank_name = bank_name || bank.bank_name;
        bank.account_no = account_no || bank.account_no;
        bank.ifsc_code = ifsc_code || bank.ifsc_code;
        bank.branch = branch || bank.branch;
        bank.folder_name = folder_name || bank.folder_name;

        await bank.save();

        res.json({
            msg: "Bank updated successfully",
            data: bank
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: "Server Error" });
    }
});

// 5. Delete Bank
AppRouter.delete('/link-bank/bank/:id', fetchProfileConsumer, async (req, res) => {
    try {
        const consumer = req.cprofile;
        if (!consumer) return res.status(401).json({ msg: "Unauthorized" });

        const bank = await LinkBankModel.findById(req.params.id);

        if (!bank) {
            return res.status(404).json({ msg: "Bank not found" });
        }

        // ✅ Type-safe comparison
        if (String(bank.consumer_id) !== String(consumer.membership_no)) {
            return res.status(403).json({ msg: "Unauthorized access" });
        }

        await LinkBankModel.findByIdAndDelete(req.params.id);

        res.json({
            msg: "Bank unlinked successfully",
            data: bank
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ msg: "Server Error" });
    }
});



module.exports = AppRouter;