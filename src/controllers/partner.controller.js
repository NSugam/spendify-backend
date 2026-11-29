const mongoose = require('mongoose');
const Transaction = require('../models/transaction.model');
const User = require('../models/user.model');
const AppError = require('../utils/AppError');
const responseManager = require('../utils/responseManager');
const { getCurrentTransactionMonth, getTransactionMonthFilter } = require('../utils/transactionMonthFilter');
const formatTransaction = require('../utils/formatTransaction');

const getPartnerSummary = async (req, res) => {
    const connection = req.user.myFriends.find((friend) => friend.connectionType === 'Partner');

    if (!connection || !connection.user || connection.user.equals(req.user._id)) {
        throw new AppError('Partner not found', 404);
    }

    const partner = await User.findOne({
        _id: connection.user,
        isActive: true,
        myFriends: { $elemMatch: { user: req.user._id, connectionType: 'Partner' } }
    }).select('_id currency categories name username userImageUrl');

    if (!partner) {
        throw new AppError('Partner not found', 404);
    }

    if (req.user.currency !== partner.currency) {
        throw new AppError('Partner currencies must match', 409);
    }

    const { calendar, year, month, page, limit, categoryId, partnerOnly } = req.validated.query;
    const filter = calendar
        ? { calendar, year, month }
        : getCurrentTransactionMonth(req.user.dateFormat);

    if (categoryId) {
        filter.categoryId = categoryId;
    }

    if (partnerOnly) {
        filter.partnerOnly = true;
    }

    const transactionFilter = {
        user: partnerOnly ? partner._id : { $in: [req.user._id, partner._id] },
        ...getTransactionMonthFilter(filter)
    };

    if (categoryId) {
        transactionFilter.category = new mongoose.Types.ObjectId(categoryId);
    }

    const [transactions, result] = await Promise.all([
        Transaction.find(transactionFilter)
            .sort({ englishDate: -1, createdAt: -1, _id: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        Transaction.aggregate([
            {
                $match: transactionFilter
            },
            {
                $group: {
                    _id: null,
                    totalIncome: {
                        $sum: { $cond: [{ $eq: ['$type', 'income'] }, '$amount', 0] }
                    },
                    totalExpense: {
                        $sum: { $cond: [{ $eq: ['$type', 'expense'] }, '$amount', 0] }
                    },
                    totalTransactions: { $sum: 1 }
                }
            }
        ])
    ]);

    const { totalIncome, totalExpense, totalTransactions } = result[0] || {
        totalIncome: 0,
        totalExpense: 0,
        totalTransactions: 0
    };
    const usersById = new Map(
        [req.user, partner].map((user) => [
            user._id.toString(),
            {
                profile: {
                    _id: user._id,
                    name: user.name,
                    username: user.username,
                    userImageUrl: user.userImageUrl || null
                },
                categories: new Map(user.categories.map((category) => [category._id.toString(), category]))
            }
        ])
    );
    const formattedTransactions = transactions.map((transaction) => {
        const owner = usersById.get(transaction.user.toString());

        if (!owner) {
            throw new AppError('Unable to identify transaction owner', 500);
        }

        const category = owner.categories.get(transaction.category.toString());
        return { ...formatTransaction(transaction, category), owner: owner.profile };
    });

    return responseManager.success(res, 200, 'Partner summary fetched successfully', {
        filter,
        pagination: {
            page,
            limit,
            totalTransactions,
            totalPages: Math.ceil(totalTransactions / limit)
        },
        currency: req.user.currency,
        summary: {
            totalIncome,
            totalExpense,
            netThisMonth: totalIncome - totalExpense
        },
        transactions: formattedTransactions,
    });
};

module.exports = { getPartnerSummary };
