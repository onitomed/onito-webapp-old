const express = require('express')
const router = express.Router()
const { registerUser, getSignupProfile, loginUser, getMe, forgotPassword, resetPassword } = require('../controllers/userController')
const { protect } = require('../middleware/authMiddleware')

router.post('/', registerUser)
router.post('/signup-link', getSignupProfile)
router.post('/login', loginUser)
router.post('/forgot-password', forgotPassword)
router.post('/reset-password', resetPassword)
router.get('/me', protect, getMe)


module.exports = router