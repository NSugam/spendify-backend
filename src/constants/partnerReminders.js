const PARTNER_REMINDERS = {
    drink_water: {
        type: 'drink_water_reminder',
        title: 'Stay hydrated 💧',
        body: (name) => `${name} reminds you to drink some water.`,
    },
    add_transaction: {
        type: 'add_transaction_reminder',
        title: 'Transaction reminder 💛',
        body: (name) => `${name} reminds you to add your transactions.`,
        screen: 'transactions',
    },
    study: {
        type: 'study_reminder',
        title: 'Study time 📚',
        body: (name) => `${name} reminds you to get back to studying.`,
    },
    send_message: {
        type: 'send_message_reminder',
        title: 'A little hello 💌',
        body: (name) => `${name} would love to hear from you.`,
    },

    smile: {
        type: 'smile_reminder',
        title: 'Smile a little 😊',
        body: (name) => `${name} reminds you to smile today.`,
    },

    miss_you: {
        type: 'miss_you_reminder',
        title: 'Thinking of you ❤️',
        body: (name) => `${name} is thinking about you.`,
    },

    good_night: {
        type: 'good_night_reminder',
        title: 'Sweet dreams 🌙',
        body: (name) => `${name} wishes you a peaceful night.`,
    },
};

const PARTNER_REMINDER_COOLDOWN_MINUTES = 15;

module.exports = { PARTNER_REMINDERS, PARTNER_REMINDER_COOLDOWN_MINUTES };
