const { z } = require('zod');
const { getTransactionsSchema } = require('./transaction.validation');
const { PARTNER_REMINDERS } = require('../constants/partnerReminders');

const getPartnerSummarySchema = getTransactionsSchema.safeExtend({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    categoryId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid category ID').optional(),
    partnerOnly: z.enum(['true', 'false']).transform((value) => value === 'true').optional()
}).refine(
    ({ page, limit }) => Number.isSafeInteger((page - 1) * limit),
    { path: ['page'], message: 'Page offset is too large' }
);

const notifyPartnerSchema = z.object({
    reminder: z.enum(Object.keys(PARTNER_REMINDERS))
});

module.exports = { getPartnerSummarySchema, notifyPartnerSchema };
