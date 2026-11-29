const { z } = require('zod');
const { getTransactionsSchema } = require('./transaction.validation');

const getPartnerSummarySchema = getTransactionsSchema.safeExtend({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20)
}).refine(
    ({ page, limit }) => Number.isSafeInteger((page - 1) * limit),
    { path: ['page'], message: 'Page offset is too large' }
);

module.exports = { getPartnerSummarySchema };
