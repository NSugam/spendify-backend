const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../src/models/user.model');
const Transaction = require('../src/models/transaction.model');
const seedDefaultCategories = require('../src/utils/seedDefaultCategories');
const { planCategoryMigration, migrateUser } = require('../scripts/migrate-default-categories');

test('default category IDs are stable and distinct across users, while custom IDs remain unique', () => {
    const first = new User({ categories: seedDefaultCategories() });
    const second = new User({ categories: seedDefaultCategories() });
    const firstIds = first.categories.map((category) => category._id.toString());
    const secondIds = second.categories.map((category) => category._id.toString());

    assert.deepEqual(firstIds, secondIds);
    assert.equal(new Set(firstIds).size, firstIds.length);
    assert.ok(first.categories.every((category) => category.isActive));

    first.categories.push({ label: 'Custom', value: 'custom', icon: 'Star', type: 'expense' });
    second.categories.push({ label: 'Custom', value: 'custom', icon: 'Star', type: 'expense' });
    assert.notEqual(first.categories.at(-1)._id.toString(), second.categories.at(-1)._id.toString());
    assert.equal(firstIds.includes(first.categories.at(-1)._id.toString()), false);
});

test('migration matches value and type, preserves category edits, and is idempotent', () => {
    const food = seedDefaultCategories().find((category) => category.value === 'food');
    const oldId = new mongoose.Types.ObjectId();
    const changedTypeId = new mongoose.Types.ObjectId();
    const customId = new mongoose.Types.ObjectId();
    const categories = [
        { ...food, _id: oldId, label: 'My food', isActive: false },
        { _id: changedTypeId, value: 'salary', type: 'expense', label: 'Changed type' },
        { _id: customId, value: 'custom', type: 'expense', label: 'Custom' }
    ];

    const plan = planCategoryMigration(categories);
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.changes[0].from.toString(), oldId.toString());
    assert.equal(plan.changes[0].to.toString(), food._id);
    assert.equal(plan.categories[0]._id.toString(), food._id);
    assert.equal(plan.categories[0].label, 'My food');
    assert.equal(plan.categories[0].isActive, false);
    assert.equal(plan.categories[1]._id.toString(), changedTypeId.toString());
    assert.equal(plan.categories[2]._id.toString(), customId.toString());
    assert.equal(planCategoryMigration(plan.categories).changes.length, 0);
});

test('migration refuses ID collisions and ambiguous matching categories', () => {
    const food = seedDefaultCategories().find((category) => category.value === 'food');
    const oldId = new mongoose.Types.ObjectId();
    assert.throws(() => planCategoryMigration([
        { ...food, _id: oldId },
        { _id: new mongoose.Types.ObjectId(food._id), value: 'custom', type: 'expense' }
    ]), /Conflicting category ID/);
    assert.throws(() => planCategoryMigration([
        { ...food, _id: oldId },
        { ...food, _id: new mongoose.Types.ObjectId() }
    ]), /Conflicting category ID/);
});

test('migration updates the user and transaction references in the same session', async (t) => {
    const userId = new mongoose.Types.ObjectId();
    const food = seedDefaultCategories().find((category) => category.value === 'food');
    const oldId = new mongoose.Types.ObjectId();
    const session = { withTransaction: async (callback) => callback() };
    const find = t.mock.method(User.collection, 'findOne', async () => ({
        _id: userId,
        categories: [{ ...food, _id: oldId }]
    }));
    const updateUser = t.mock.method(User.collection, 'updateOne', async () => ({ matchedCount: 1 }));
    const updateTransactions = t.mock.method(Transaction.collection, 'updateMany', async () => ({ matchedCount: 2 }));

    assert.equal(await migrateUser(userId, session), 1);
    assert.equal(find.mock.calls[0].arguments[1].session, session);
    assert.equal(updateUser.mock.calls[0].arguments[1].$set.categories[0]._id.toString(), food._id);
    assert.equal(updateUser.mock.calls[0].arguments[2].session, session);
    assert.deepEqual(updateTransactions.mock.calls[0].arguments[0], { user: userId, category: oldId });
    assert.equal(updateTransactions.mock.calls[0].arguments[1].$set.category.toString(), food._id);
    assert.equal(updateTransactions.mock.calls[0].arguments[2].session, session);
});
