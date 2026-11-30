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
};

const PARTNER_REMINDER_COOLDOWN_MINUTES = 15;

module.exports = { PARTNER_REMINDERS, PARTNER_REMINDER_COOLDOWN_MINUTES };
