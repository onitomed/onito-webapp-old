const asyncHandler = require('express-async-handler')
const { getPdfFromDatastore } = require('../services/datastoreService')
const jwt = require('jsonwebtoken')

const getShareLink = asyncHandler(async (req, res) => {
    let token = ''
    if (req.data) {
        if (data.duration) {
            if (req.patient && req.patient.id)
                token = generateToken(req.patient.id, duration)
            else
                generateToken(req.user.id, duration)
        }
    }
    else {
        if (req.patient && req.patient.id)
            token = generateToken(req.patient.id)
        else
            generateToken(req.user.id)
    }
    const urlToken = Buffer.from(token).toString('base64url')
    res.status(200).json({link: `${urlToken}`})
})
const getSharedPatientData = asyncHandler(async (req, res) => {
    const token = Buffer.from(req.params.id, 'base64url').toString()
    let decoded
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET)
    } catch (error) {
        res.status(401)
        if (error.name == 'TokenExpiredError')
            throw new Error('TokenExpiredError')
        else
            throw new Error('Invalid link')
    }

    // Accept view links only: those with scope 'view', and the older share
    // links issued before scopes existed (no scope, no pid). Invite links
    // and login tokens (which carry a pid) are rejected.
    const isViewLink = decoded.scope === 'view' || (!decoded.scope && !decoded.pid)
    if (!isViewLink) {
        res.status(401)
        throw new Error('Invalid link')
    }

    try {
        const base64Pdf = await getPdfFromDatastore(decoded.id)
        res.contentType("application/pdf")
        res.setHeader( "Content-Disposition", "inline")
        res.status(200).send({base64Pdf: base64Pdf})
    } catch (error) {
        res.status(500)
        throw new Error('Unable to load reports')
    }
})

const generateToken = (id, duration='30d') => {
    return jwt.sign({ id, scope: 'view' }, process.env.JWT_SECRET, {
        expiresIn: duration,
    })
}

module.exports = {
    getShareLink,
    getSharedPatientData
}