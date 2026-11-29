const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../src/models/user.model');
const Transaction = require('../src/models/transaction.model');
const { getPartnerSummary } = require('../src/controllers/partner.controller');
const { getTransactions } = require('../src/controllers/transaction.controller');
const { getTransactionsSchema } = require('../src/validations/transaction.validation');
const { getCurrentTransactionMonth, getTransactionMonthFilter } = require('../src/utils/transactionMonthFilter');

const userId = new mongoose.Types.ObjectId();
const partnerId = new mongoose.Types.ObjectId();

const makeRequest = (query = {}) => ({
    user: {
        _id: userId,
        currency: 'Rs.',
        dateFormat: 'en',
        myFriends: [{ user: partnerId, connectionType: 'Partner' }]
    },
    validated: { query }
});

const response = () => ({
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

test('partner summary scopes both users to the selected month and returns the combined net', async (t) => {
    const findPartner = t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.' })
    }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => [
        { totalIncome: 1500, totalExpense: 900 }
    ]);
    const req = makeRequest({ calendar: 'english', year: 2026, month: 12 });
    const res = response();

    await getPartnerSummary(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data, {
        filter: { calendar: 'english', year: 2026, month: 12 },
        currency: 'Rs.',
        summary: { totalIncome: 1500, totalExpense: 900, netThisMonth: 600 }
    });
    assert.deepEqual(findPartner.mock.calls[0].arguments[0], {
        _id: partnerId,
        isActive: true,
        myFriends: { $elemMatch: { user: userId, connectionType: 'Partner' } }
    });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$match, {
        user: { $in: [userId, partnerId] },
        englishDate: {
            $gte: new Date('2026-11-30T18:15:00.000Z'),
            $lt: new Date('2026-12-31T18:15:00.000Z')
        }
    });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][1].$group, {
        _id: null,
        totalIncome: { $sum: { $cond: [{ $eq: ['$type', 'income'] }, '$amount', 0] } },
        totalExpense: { $sum: { $cond: [{ $eq: ['$type', 'expense'] }, '$amount', 0] } }
    });
});

test('partner summary returns zero totals for an empty Nepali month', async (t) => {
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.' })
    }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const res = response();

    await getPartnerSummary(makeRequest({ calendar: 'nepali', year: 2083, month: 1 }), res);

    assert.deepEqual(res.body.data.summary, { totalIncome: 0, totalExpense: 0, netThisMonth: 0 });
    assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$match, {
        user: { $in: [userId, partnerId] },
        'nepaliDate.year': 2083,
        'nepaliDate.month': 1
    });
});

test('omitted filters use the user calendar and allow a negative net', async (t) => {
    t.mock.method(User, 'findOne', () => ({
        select: async () => ({ _id: partnerId, currency: 'Rs.' })
    }));
    t.mock.method(Transaction, 'aggregate', async () => [{ totalIncome: 100, totalExpense: 250 }]);
    const req = makeRequest();
    req.user.dateFormat = 'np';
    const res = response();
    const expectedMonth = getCurrentTransactionMonth('np');

    await getPartnerSummary(req, res);

    assert.deepEqual(res.body.data.filter, expectedMonth);
    assert.equal(res.body.data.summary.netThisMonth, -150);
});

test('partner summary rejects absent, non-mutual, and mismatched-currency partners', async (t) => {
    let partner = null;
    t.mock.method(User, 'findOne', () => ({ select: async () => partner }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const req = makeRequest();

    req.user.myFriends = [];
    await assert.rejects(getPartnerSummary(req, response()), { statusCode: 404 });
    req.user.myFriends = [{ user: partnerId, connectionType: 'Partner' }];
    await assert.rejects(getPartnerSummary(req, response()), { statusCode: 404 });
    partner = { _id: partnerId, currency: 'USD' };
    await assert.rejects(getPartnerSummary(req, response()), { statusCode: 409 });
    assert.equal(aggregate.mock.callCount(), 0);
});

test('current month follows Kathmandu boundaries and the requested calendar', () => {
    const beforeNewYear = new Date('2026-04-13T18:14:59Z');
    const afterNewYear = new Date('2026-04-13T18:15:00Z');
    assert.deepEqual(getCurrentTransactionMonth('np', beforeNewYear), {
        calendar: 'nepali', year: 2082, month: 12
    });
    assert.deepEqual(getCurrentTransactionMonth('np', afterNewYear), {
        calendar: 'nepali', year: 2083, month: 1
    });
    assert.deepEqual(getCurrentTransactionMonth('en', new Date('2026-12-31T18:15:00Z')), {
        calendar: 'english', year: 2027, month: 1
    });
    assert.deepEqual(getTransactionMonthFilter({ calendar: 'english', year: 2026, month: 12 }), {
        englishDate: {
            $gte: new Date('2026-11-30T18:15:00Z'),
            $lt: new Date('2026-12-31T18:15:00Z')
        }
    });
});

test('month filters must be complete and valid', () => {
    assert.equal(getTransactionsSchema.safeParse({}).success, true);
    assert.equal(getTransactionsSchema.safeParse({ calendar: 'english', year: '2026', month: '12' }).success, true);
    assert.equal(getTransactionsSchema.safeParse({ calendar: 'english', year: '2026' }).success, false);
    assert.equal(getTransactionsSchema.safeParse({ calendar: 'nepali', year: '2083', month: '13' }).success, false);
});

test('transaction listing retains unfiltered and month-filtered behavior', async (t) => {
    const find = t.mock.method(Transaction, 'find', () => ({
        sort: () => ({ lean: async () => [] })
    }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const req = { user: { _id: userId, categories: [] }, validated: { query: {} } };
    const unfiltered = response();

    await getTransactions(req, unfiltered);
    assert.deepEqual(find.mock.calls[0].arguments[0], { user: userId });
    assert.equal(unfiltered.body.data.filter, null);

    req.validated.query = { calendar: 'nepali', year: 2083, month: 1 };
    const filtered = response();
    await getTransactions(req, filtered);
    assert.deepEqual(find.mock.calls[1].arguments[0], {
        user: userId, 'nepaliDate.year': 2083, 'nepaliDate.month': 1
    });
    assert.deepEqual(aggregate.mock.calls[1].arguments[0][0].$match, find.mock.calls[1].arguments[0]);
    assert.deepEqual(filtered.body.data.filter, req.validated.query);
});
