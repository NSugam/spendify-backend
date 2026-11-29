require('dotenv').config();

const mongoose = require('mongoose');
const User = require('../src/models/user.model');
const connectDatabase = require('../src/config/database');

const migrateMyFriends = async () => {
    await connectDatabase();

    const users = await User.collection.find(
        {},
        { projection: { _id: 1, username: 1 } }
    ).toArray();
    const userIds = new Set(users.map((user) => user._id.toString()));
    const userIdByUsername = new Map(
        users.map((user) => [user.username.toLowerCase(), user._id])
    );
    const owners = await User.collection.find(
        { myFriends: { $type: 'array', $ne: [] } },
        { projection: { _id: 1, myFriends: 1 } }
    ).toArray();
    const updates = [];
    const unresolved = [];

    for (const owner of owners) {
        const friendIds = new Map();

        for (const friend of owner.myFriends) {
            let friendId;

            if (friend instanceof mongoose.Types.ObjectId) {
                friendId = friend;
            } else if (friend && typeof friend === 'object') {
                friendId = friend.userId instanceof mongoose.Types.ObjectId
                    ? friend.userId
                    : userIdByUsername.get(friend.username?.toLowerCase());
            }

            if (!friendId || !userIds.has(friendId.toString())) {
                unresolved.push({
                    ownerId: owner._id.toString(),
                    username: friend?.username || null
                });
                continue;
            }

            friendIds.set(friendId.toString(), friendId);
        }

        updates.push({
            updateOne: {
                filter: { _id: owner._id },
                update: { $set: { myFriends: [...friendIds.values()] } }
            }
        });
    }

    if (unresolved.length > 0) {
        throw new Error(
            `Cannot resolve ${unresolved.length} friend record(s); no records were migrated. ` +
            JSON.stringify(unresolved)
        );
    }

    if (updates.length > 0) {
        await User.collection.bulkWrite(updates);
    }

    console.log(`Migrated friend IDs for ${updates.length} user(s).`);
};

migrateMyFriends()
    .catch((error) => {
        console.error('Friend migration failed:', error);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
