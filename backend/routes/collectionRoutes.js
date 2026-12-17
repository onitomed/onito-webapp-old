const express = require('express')
const router = express.Router()
const { bookCollection, getCollections } = require('../controllers/collectionController')
const { protect } = require('../middleware/authMiddleware')

router.route('/').get(protect, getCollections).post(protect, bookCollection)

module.exports = router
