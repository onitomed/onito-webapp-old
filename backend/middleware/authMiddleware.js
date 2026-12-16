const jwt = require('jsonwebtoken')
const asyncHandler = require('express-async-handler')
const User = require('../models/userModel')
const Patient = require('../models/patientModel')

const protect = asyncHandler(async (req, res, next) => {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer')) {
        res.status(401)
        throw new Error('Not authorized, no token')
    }

    let decoded
    try {
        decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET)
    } catch (error) {
        res.status(401)
        if (error.name == 'TokenExpiredError')
            throw new Error('Token expired')
        else
            throw new Error('Not authorized')
    }


    if (decoded.scope) {
        res.status(401)
        throw new Error('Not authorized')
    }

    req.user = await User.findById(decoded.id).select('-password')
    if (!req.user) {
        res.status(401)
        throw new Error('Not authorized')
    }

    if (decoded.pid) {
        const patient = await Patient.findById(decoded.pid)
        if (!patient || !patient.users.some((u) => u.equals(req.user._id))) {
            res.status(403)
            throw new Error('No access to this patient')
        }
        req.patient = patient
    }

    next()
})

module.exports = { protect }
