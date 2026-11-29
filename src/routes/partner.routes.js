const router = require('express').Router();
const { getPartnerSummary } = require('../controllers/partner.controller');
const authenticate = require('../middleware/authenticate');
const validate = require('../middleware/validate');
const { getTransactionsSchema } = require('../validations/transaction.validation');

router.get('/summary', authenticate, validate(getTransactionsSchema, 'query'), getPartnerSummary);

module.exports = router;
