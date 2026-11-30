const router = require('express').Router();
const { getPartnerSummary, notifyPartner } = require('../controllers/partner.controller');
const authenticate = require('../middleware/authenticate');
const validate = require('../middleware/validate');
const { getPartnerSummarySchema, notifyPartnerSchema } = require('../validations/partner.validation');

router.get('/summary', authenticate, validate(getPartnerSummarySchema, 'query'), getPartnerSummary);
router.post('/notify', authenticate, validate(notifyPartnerSchema), notifyPartner);

module.exports = router;
