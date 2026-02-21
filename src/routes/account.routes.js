const router = require('express').Router();
const ctrl   = require('../controllers/account.controller');

router.get('/',                        ctrl.listAccounts);
router.get('/asset-types',             ctrl.listAssetTypes);
router.get('/:accountId',              ctrl.getAccount);
router.get('/:accountId/wallets',      ctrl.getAccountWallets);

module.exports = router;
