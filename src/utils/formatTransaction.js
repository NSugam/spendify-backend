const formatTransaction = (transaction, category) => ({
    ...transaction,
    category: category
        ? {
            _id: category._id,
            label: category.label,
            value: category.value,
            icon: category.icon
        }
        : null
});

module.exports = formatTransaction;
