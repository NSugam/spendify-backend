const router = require('express').Router();
const { getPartnerSummary } = require('../controllers/partner.controller');
const authenticate = require('../middleware/authenticate');
const validate = require('../middleware/validate');
const { getPartnerSummarySchema } = require('../validations/partner.validation');

router.get('/summary', authenticate, validate(getPartnerSummarySchema, 'query'), getPartnerSummary);

module.exports = router;
