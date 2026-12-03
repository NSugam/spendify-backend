const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Transaction = require('../src/models/transaction.model');
const UserDevice = require('../src/models/userDevice.model');
const { getCurrentTransactionMonth, getTransactionMonthFilter } = require('../src/utils/transactionMonthFilter');

const messagingPath = require.resolve('firebase-admin/messaging');
const firebasePath = require.resolve('../src/config/firebase');
const previousMessaging = require.cache[messagingPath];
const previousFirebase = require.cache[firebasePath];
let multicast;
require.cache[messagingPath] = {
    exports: { getMessaging: () => ({ sendEachForMulticast: (...args) => multicast(...args) }) }
};
require.cache[firebasePath] = { exports: {} };
const notificationService = require('../src/services/notification.service');
if (previousMessaging) require.cache[messagingPath] = previousMessaging;
else delete require.cache[messagingPath];
if (previousFirebase) require.cache[firebasePath] = previousFirebase;
else delete require.cache[firebasePath];

const { createTransaction } = require('../src/controllers/transaction.controller');

const makeRequest = (type = 'expense', dateFormat = 'en') => ({
    user: {
        _id: new mongoose.Types.ObjectId(),
        dateFormat,
        monthlyLimit: 5000,
        myFriends: [],
        categories: { id: () => ({ type, isActive: true }) }
    },
    body: { name: 'Test', amount: 100, type, category: 'category' }
});

const makeResponse = () => ({
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
});

test('expense notifications use the current user calendar month and the inclusive 80% threshold', async (t) => {
    for (const [total, percentage] of [[null, null], [3999, null], [4000, '80'], [4567, '91.34'], [6000, '120']]) {
        for (const dateFormat of ['en', 'np']) {
            await t.test(`${dateFormat}: ${total}`, async (t) => {
                const req = makeRequest('expense', dateFormat);
                const res = makeResponse();
                t.mock.method(Transaction, 'create', async () => ({ _id: 'transaction', type: 'expense' }));
                const aggregate = t.mock.method(Transaction, 'aggregate', async () =>
                    total === null ? [] : [{ totalExpense: total }]
                );
                const send = t.mock.method(notificationService, 'sendNotificationToUser', async () =>
                    ({ success: true, successCount: 1, failureCount: 0 })
                );

                await createTransaction(req, res);

                assert.equal(res.statusCode, 201);
                assert.equal(res.body.data.motifiyUserLimit, percentage !== null);
                assert.deepEqual(aggregate.mock.calls[0].arguments[0][0].$match, {
                    user: req.user._id,
                    type: 'expense',
                    ...getTransactionMonthFilter(getCurrentTransactionMonth(dateFormat))
                });
                assert.equal(send.mock.callCount(), percentage === null ? 0 : 1);
                if (percentage !== null) {
                    assert.equal(send.mock.calls[0].arguments[0], req.user._id);
                    assert.equal(send.mock.calls[0].arguments[1].body, `You have reached ${percentage}% of your monthly expense limit.`);
                    assert.equal(send.mock.calls[0].arguments[2].type, 'monthly_expense_limit');
                    assert.deepEqual(send.mock.calls[0].arguments[3], { sticky: true });
                }
            });
        }
    }
});

test('income creation does not check or send an expense notification', async (t) => {
    const req = makeRequest('income');
    const res = makeResponse();
    t.mock.method(Transaction, 'create', async () => ({ _id: 'transaction', type: 'income' }));
    const aggregate = t.mock.method(Transaction, 'aggregate', async () => []);
    const send = t.mock.method(notificationService, 'sendNotificationToUser', async () => ({}));

    await createTransaction(req, res);

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.data.motifiyUserLimit, false);
    assert.equal(aggregate.mock.callCount(), 0);
    assert.equal(send.mock.callCount(), 0);
});

test('notification errors are logged without failing an already-created transaction', async (t) => {
    const req = makeRequest();
    const res = makeResponse();
    t.mock.method(Transaction, 'create', async () => ({ _id: 'transaction', type: 'expense' }));
    t.mock.method(Transaction, 'aggregate', async () => [{ totalExpense: 4000 }]);
    t.mock.method(notificationService, 'sendNotificationToUser', async () => { throw new Error('delivery failed'); });
    const log = t.mock.method(console, 'error', () => {});

    await createTransaction(req, res);

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.data.motifiyUserLimit, false);
    assert.equal(log.mock.callCount(), 1);
});

test('notification result reflects successful delivery to at least one device', async (t) => {
    for (const [result, expected] of [
        [{ success: false, message: 'No active devices found.' }, false],
        [{ success: true, successCount: 0, failureCount: 1 }, false],
        [{ success: true, successCount: 1, failureCount: 1 }, true]
    ]) {
        await t.test(JSON.stringify(result), async (t) => {
            const req = makeRequest();
            const res = makeResponse();
            t.mock.method(Transaction, 'create', async () => ({ _id: 'transaction', type: 'expense' }));
            t.mock.method(Transaction, 'aggregate', async () => [{ totalExpense: 4000 }]);
            t.mock.method(notificationService, 'sendNotificationToUser', async () => result);
            t.mock.method(console, 'error', () => {});

            await createTransaction(req, res);

            assert.equal(res.statusCode, 201);
            assert.equal(res.body.data.motifiyUserLimit, expected);
        });
    }
});

test('sticky is passed to Android only when requested', async (t) => {
    t.mock.method(UserDevice, 'find', () => ({
        select: async () => [{ _id: 'device', token: 'token' }]
    }));
    const messages = [];
    multicast = async (message) => {
        messages.push(message);
        return { responses: [{ success: true }], successCount: 1, failureCount: 0 };
    };

    await notificationService.sendNotificationToUser('user', { title: 'Title', body: 'Body' });
    await notificationService.sendNotificationToUser('user', { title: 'Title', body: 'Body' }, {}, { sticky: true });

    assert.equal(messages[0].android.notification.sticky, undefined);
    assert.equal(messages[1].android.notification.sticky, true);
});
