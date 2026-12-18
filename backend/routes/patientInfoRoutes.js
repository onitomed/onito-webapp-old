const express = require('express')
const router = express.Router()
const { getPatientInfo, updatePatientBasics, addPatientInfoItem, updatePatientInfoItem, deletePatientInfoItem } = require('../controllers/patientInfoController')
const { protect } = require('../middleware/authMiddleware')

router.route('/').get(protect, getPatientInfo).put(protect, updatePatientBasics)
router.route('/items').post(protect, addPatientInfoItem)
router.route('/items/:id').put(protect, updatePatientInfoItem).delete(protect, deletePatientInfoItem)

module.exports = router
