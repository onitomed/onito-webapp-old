const express = require('express')
const router = express.Router()
const { getPatient, addPatient, updatePatient, deletePatient, getPatientsForUser, addPatientAccess, createInvite, getGrantedAccess, revokeAccess, getSelf, deleteDependent } = require('../controllers/patientController')
const { protect } = require('../middleware/authMiddleware')

router.route('/').get(protect, getSelf).post(protect, addPatient).delete(protect, deletePatient).put(protect, updatePatient)
router.route('/user').get(protect, getPatientsForUser).post(protect, addPatientAccess)
router.route('/invite').post(protect, createInvite)
router.route('/access').get(protect, getGrantedAccess)
router.route('/access/:patientId/:userId').delete(protect, revokeAccess)
router.route('/:id').get(protect, getPatient).delete(protect, deleteDependent)

module.exports = router