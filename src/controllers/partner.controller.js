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
    }).select('_id currency categories');

    if (!partner) {
        throw new AppError('Partner not found', 404);
    }

    if (req.user.currency !== partner.currency) {
        throw new AppError('Partner currencies must match', 409);
    }

    const { calendar, year, month } = req.validated.query;
    const filter = calendar
        ? { calendar, year, month }
        : getCurrentTransactionMonth(req.user.dateFormat);

    const transactionFilter = {
        user: { $in: [req.user._id, partner._id] },
        ...getTransactionMonthFilter(filter)
    };

    const [transactions, result] = await Promise.all([
        Transaction.find(transactionFilter)
            .sort({ englishDate: -1, createdAt: -1 })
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
                    }
                }
            }
        ])
    ]);

    const { totalIncome, totalExpense } = result[0] || { totalIncome: 0, totalExpense: 0 };
    const categoriesByUser = new Map(
        [req.user, partner].map((user) => [
            user._id.toString(),
            new Map(user.categories.map((category) => [category._id.toString(), category]))
        ])
    );
    const formattedTransactions = transactions.map((transaction) => {
        const categories = categoriesByUser.get(transaction.user.toString());
        const category = categories && categories.get(transaction.category.toString());
        return formatTransaction(transaction, category);
    });

    return responseManager.success(res, 200, 'Partner summary fetched successfully', {
        filter,
        currency: req.user.currency,
        summary: {
            totalIncome,
            totalExpense,
            netThisMonth: totalIncome - totalExpense
        },
        transactions: formattedTransactions
    });
};

module.exports = { getPartnerSummary };
