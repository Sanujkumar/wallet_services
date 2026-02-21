const router = require('express').Router();
const ctrl   = require('../controllers/wallet.controller');
const { validateBody } = require('../middleware/validate');

// Read
router.get('/:walletId/balance', ctrl.getBalance);
router.get('/:walletId/ledger',  ctrl.getLedger);

// Write – all require idempotencyKey + amount + assetTypeId
const txFields = ['idempotencyKey', 'amount', 'assetTypeId'];

router.post('/:walletId/top-up', validateBody(txFields), ctrl.topUp);
router.post('/:walletId/bonus',  validateBody(txFields), ctrl.issueBonus);
router.post('/:walletId/spend',  validateBody(txFields), ctrl.spend);

module.exports = router;
