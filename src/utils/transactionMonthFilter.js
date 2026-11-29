const NepaliDate = require('nepali-date-converter');
const getKathmanduDayRange = require('./kathmanduDayRange');

const getCurrentTransactionMonth = (dateFormat, now = new Date()) => {
    const [year, month, day] = getKathmanduDayRange(now).localDate.split('-').map(Number);

    if (dateFormat === 'np') {
        const nepaliDate = new NepaliDate(new Date(year, month - 1, day, 12));
        return {
            calendar: 'nepali',
            year: nepaliDate.getYear(),
            month: nepaliDate.getMonth() + 1
        };
    }

    return { calendar: 'english', year, month };
};

const getTransactionMonthFilter = ({ calendar, year, month }) => {
    if (calendar === 'english') {
        const offset = (5 * 60 + 45) * 60 * 1000;
        return {
            englishDate: {
                $gte: new Date(Date.UTC(year, month - 1, 1) - offset),
                $lt: new Date(Date.UTC(year, month, 1) - offset)
            }
        };
    }

    return {
        'nepaliDate.year': year,
        'nepaliDate.month': month
    };
};

module.exports = { getCurrentTransactionMonth, getTransactionMonthFilter };
