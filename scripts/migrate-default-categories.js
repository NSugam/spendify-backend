// Dry-run: npm run migrate:categories
// Apply only with all application writes stopped and a transaction-capable MongoDB deployment:
// npm run migrate:categories -- --apply --confirm-writes-stopped
// Matching is by current value and type; modified or custom categories may be indistinguishable.
const mongoose = require('mongoose');
const User = require('../src/models/user.model');
const Transaction = require('../src/models/transaction.model');
const defaultCategories = require('../src/constants/defaultCategories');

const defaultsByKey = new Map(
    defaultCategories.map((category) => [`${category.type}:${category.value}`, category])
);

const planCategoryMigration = (categories) => {
    const ids = new Set();
    const changes = [];

    for (const category of categories) {
        if (!(category._id instanceof mongoose.Types.ObjectId)) {
            throw new Error('Category has an invalid ID');
        }
        const id = category._id.toString();
        if (ids.has(id)) {
            throw new Error(`Duplicate category ID: ${id}`);
        }
        ids.add(id);
    }

    const newIds = new Set();
    const migratedCategories = categories.map((category) => {
        const defaultCategory = defaultsByKey.get(`${category.type}:${category.value}`);
        if (!defaultCategory) return category;

        const oldId = category._id.toString();
        const newId = defaultCategory._id;
        if (newIds.has(newId) || (oldId !== newId && ids.has(newId))) {
            throw new Error(`Conflicting category ID: ${newId}`);
        }
        newIds.add(newId);

        if (oldId === newId) return category;

        const targetId = new mongoose.Types.ObjectId(newId);
        changes.push({ from: category._id, to: targetId });
        return { ...category, _id: targetId };
    });

    return { categories: migratedCategories, changes };
};

const getCategories = (user) => {
    if (user.categories === undefined) return [];
    if (!Array.isArray(user.categories)) {
        throw new Error(`Invalid categories for user ${user._id}`);
    }
    return user.categories;
};

const migrateUser = async (userId, session) => {
    let changeCount = 0;
    await session.withTransaction(async () => {
        const user = await User.collection.findOne(
            { _id: userId },
            { projection: { categories: 1 }, session }
        );
        if (!user) throw new Error(`User ${userId} no longer exists`);

        const plan = planCategoryMigration(getCategories(user));
        changeCount = plan.changes.length;
        if (changeCount === 0) return;

        const update = await User.collection.updateOne(
            { _id: userId },
            { $set: { categories: plan.categories } },
            { session }
        );
        if (update.matchedCount !== 1) throw new Error(`User ${userId} no longer exists`);

        for (const change of plan.changes) {
            await Transaction.collection.updateMany(
                { user: userId, category: change.from },
                { $set: { category: change.to } },
                { session }
            );
        }
    });
    return changeCount;
};

const run = async () => {
    const args = process.argv.slice(2);
    if (args.some((arg) => !['--apply', '--confirm-writes-stopped'].includes(arg))) {
        throw new Error('Usage: npm run migrate:categories -- [--apply --confirm-writes-stopped]');
    }
    const apply = args.includes('--apply');
    if (apply !== args.includes('--confirm-writes-stopped')) {
        throw new Error('Use --apply and --confirm-writes-stopped together after stopping all application writes');
    }

    require('dotenv').config();
    const connectDatabase = require('../src/config/database');
    await connectDatabase();

    let usersChanged = 0;
    let categoriesChanged = 0;
    const cursor = User.collection.find({}, { projection: { categories: 1 } });
    const session = apply ? await mongoose.startSession() : null;

    try {
        for await (const user of cursor) {
            const count = apply
                ? await migrateUser(user._id, session)
                : planCategoryMigration(getCategories(user)).changes.length;
            if (count > 0) {
                usersChanged++;
                categoriesChanged += count;
            }
        }
    } finally {
        await cursor.close();
        if (session) await session.endSession();
    }

    console.log(`${apply ? 'Migrated' : 'Would migrate'} ${categoriesChanged} categories for ${usersChanged} users.`);
};

if (require.main === module) {
    run()
        .catch((error) => {
            console.error('Category migration failed:', error);
            process.exitCode = 1;
        })
        .finally(() => mongoose.disconnect());
}

module.exports = { planCategoryMigration, migrateUser };
