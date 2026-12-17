const express = require('express')
const router = express.Router()
const { bookCollection, getCollections, getCollection, updateCollection, cancelCollection } = require('../controllers/collectionController')
const { protect } = require('../middleware/authMiddleware')

router.route('/').get(protect, getCollections).post(protect, bookCollection)
router.route('/:id').get(protect, getCollection).put(protect, updateCollection).delete(protect, cancelCollection)

module.exports = router
