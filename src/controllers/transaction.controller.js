const Transaction = require('../models/transaction.model');
const User = require('../models/user.model');
const AppError = require('../utils/AppError');
const responseManager = require('../utils/responseManager');
const { getCurrentTransactionMonth, getTransactionMonthFilter } = require('../utils/transactionMonthFilter');
const formatTransaction = require('../utils/formatTransaction');

const notifyPartner = async (user, transaction) => {
    const connection = user.myFriends.find((friend) => friend.connectionType === 'Partner');

    if (connection && connection.user && connection.user.toString() !== user._id.toString()) {
        try {
            const partner = await User.exists({
                _id: connection.user,
                isActive: true,
                myFriends: { $elemMatch: { user: user._id, connectionType: 'Partner' } }
            });

            if (partner) {
                const { sendNotificationToUser } = require('../services/notification.service');
                const result = await sendNotificationToUser(
                    connection.user,
                    {
                        title: 'New partner transaction 💰',
                        body: `${user.name.split(" ")[0]} added new transaction of ${partner.currency} ${transaction.amount}`
                    },
                    {
                        type: 'partner_transaction',
                        screen: 'transactions',
                        transactionId: transaction._id
                    }
                );

                if (result.failureCount) {
                    console.error('Partner transaction notification delivery failed:', result);
                }
            }
        } catch (error) {
            console.error('Failed to send partner transaction notification:', error);
        }
    }
};

const notifyExpenseLimit = async (user, transaction) => {
    if (transaction.type !== 'expense') return false;

    try {
        const month = getCurrentTransactionMonth(user.dateFormat);
        const [summary] = await Transaction.aggregate([
            {
                $match: {
                    user: user._id,
                    type: 'expense',
                    ...getTransactionMonthFilter(month)
                }
            },
            { $group: { _id: null, totalExpense: { $sum: '$amount' } } }
        ]);

        if (!summary || summary.totalExpense < user.monthlyLimit * 0.8) return false;

        const { sendNotificationToUser } = require('../services/notification.service');
        const result = await sendNotificationToUser(
            user._id,
            {
                title: 'Monthly expense limit',
                body: `You have reached ${(summary.totalExpense * 100) / user.monthlyLimit}% of your monthly expense limit.`
            },
            {
                type: 'monthly_expense_limit',
                screen: 'transactions'
            },
            { sticky: true }
        );

        if (!result.success || result.failureCount) {
            console.error('Monthly expense limit notification delivery failed:', result);
        }
        return result.success && result.successCount > 0;
    } catch (error) {
        console.error('Failed to send monthly expense limit notification:', error);
        return false;
    }
};

const createTransaction = async (req, res) => {
    const {
        name,
        amount,
        type,
        category,
        englishDate,
        nepaliDate,
        iconColor,
        note
    } = req.body;

    // Find category belonging to the authenticated user
    const selectedCategory = req.user.categories.id(category);

    if (!selectedCategory || !selectedCategory.isActive) {
        throw new AppError('Invalid or inactive category', 400);
    }

    // Ensure category type matches transaction type
    if (selectedCategory.type !== type) {
        throw new AppError(
            'Category type does not match transaction type',
            400
        );
    }

    const transaction = await Transaction.create({
        user: req.user._id,
        name,
        amount,
        type,
        category,
        englishDate,
        nepaliDate,
        iconColor,
        note
    });

    const [, notifyUserLimit] = await Promise.all([
        notifyPartner(req.user, transaction),
        notifyExpenseLimit(req.user, transaction)
    ]);

    return responseManager.success(
        res,
        201,
        'Transaction created successfully',
        { transaction, notifyUserLimit }
    );
};

const getTransactions = async (req, res) => {
    const { calendar, year, month } = req.validated.query;

    const filter = {
        user: req.user._id
    };

    if (calendar) {
        Object.assign(filter, getTransactionMonthFilter({ calendar, year, month }));
    }

    // Fetch transactions and calculate summary simultaneously
    const [transactions, summaryResult, categorySummaryResult] = await Promise.all([
        Transaction.find(filter)
            .sort({ englishDate: -1, createdAt: -1 })
            .lean(),

        Transaction.aggregate([
            { $match: filter },
            {
                $group: {
                    _id: null,

                    totalIncome: {
                        $sum: {
                            $cond: [
                                { $eq: ['$type', 'income'] },
                                '$amount',
                                0
                            ]
                        }
                    },

                    totalExpense: {
                        $sum: {
                            $cond: [
                                { $eq: ['$type', 'expense'] },
                                '$amount',
                                0
                            ]
                        }
                    },

                    totalTransactions: {
                        $sum: 1
                    }
                }
            }
        ]),

        Transaction.aggregate([
            { $match: filter },
            {
                $group: {
                    _id: {
                        category: '$category',
                        type: '$type'
                    },
                    totalAmount: { $sum: '$amount' },
                    totalTransactions: { $sum: 1 }
                }
            }
        ])
    ]);

    const categoryMap = new Map(
        req.user.categories.map((category) => [
            category._id.toString(),
            category
        ])
    );

    const formattedTransactions = transactions.map((transaction) => {
        const category = categoryMap.get(
            transaction.category.toString()
        );

        return formatTransaction(transaction, category);
    });

    const summary = summaryResult[0] || {
        totalIncome: 0,
        totalExpense: 0,
        totalTransactions: 0
    };

    const categorySummary = categorySummaryResult.map((result) => {
        const category = categoryMap.get(result._id.category.toString());

        return {
            category: category
                ? {
                    _id: category._id,
                    label: category.label,
                    value: category.value,
                    icon: category.icon
                }
                : null,
            type: result._id.type,
            totalAmount: result.totalAmount,
            totalTransactions: result.totalTransactions
        };
    });

    const remainingExpenseLimit = req.user.monthlyLimit - summary.totalExpense
    const hasExpenseLimitReached = remainingExpenseLimit <= 0

    return responseManager.success(
        res,
        200,
        'Transactions fetched successfully',
        {
            filter: calendar && year && month ? { calendar, year, month } : null,
            summary: {
                totalTransactions: summary.totalTransactions,
                totalIncome: summary.totalIncome,
                totalExpense: summary.totalExpense,
                monthlyLimit: req.user.monthlyLimit,
                remainingExpenseLimit,
                hasExpenseLimitReached,
                categorySummary
            },
            transactions: formattedTransactions
        }
    );
};

const updateTransaction = async (req, res) => {
    const { id } = req.params;

    const transaction = await Transaction.findOne({
        _id: id,
        user: req.user._id
    });

    if (!transaction) {
        throw new AppError('Transaction not found', 404);
    }

    const updatedType = req.body.type || transaction.type;
    const updatedCategoryId = req.body.category || transaction.category;

    // Find the category belonging to the authenticated user
    const selectedCategory = req.user.categories.id(updatedCategoryId);

    if (!selectedCategory || !selectedCategory.isActive) {
        throw new AppError('Invalid or inactive category', 400);
    }

    // Ensure category type matches transaction type
    if (selectedCategory.type !== updatedType) {
        throw new AppError(
            'Category type does not match transaction type',
            400
        );
    }

    Object.assign(transaction, req.body);

    await transaction.save();

    return responseManager.success(
        res,
        200,
        'Transaction updated successfully',
        {
            transaction: {
                ...transaction.toObject(),
                category: {
                    _id: selectedCategory._id,
                    label: selectedCategory.label,
                    value: selectedCategory.value,
                    icon: selectedCategory.icon
                }
            }
        }
    );
};

const deleteTransaction = async (req, res) => {
    const { id } = req.params;

    const transaction = await Transaction.findOneAndDelete({
        _id: id,
        user: req.user._id
    });

    if (!transaction) {
        throw new AppError('Transaction not found', 404);
    }

    return responseManager.success(
        res,
        200,
        'Transaction deleted successfully'
    );
};

module.exports = {
    createTransaction, getTransactions, updateTransaction, deleteTransaction
};