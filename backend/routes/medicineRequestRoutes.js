const express = require('express')
const router = express.Router()
const { submitMedicineRequest } = require('../controllers/medicineRequestController')

router.post('/', submitMedicineRequest)

module.exports = router
