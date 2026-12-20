const asyncHandler = require('express-async-handler')
const jwt = require('jsonwebtoken')
const MedicineRequest = require('../models/medicineRequestModel')
const User = require('../models/userModel')
const { sendEmail } = require('../services/emailService')

const ONITO_EMAIL = 'onitomed@gmail.com'
const IP_LIMIT = 5
const EMAIL_LIMIT = 5
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const TOO_MANY = 'Too many requests. Please try again later.'

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max
const clean = (value) => (typeof value === 'string' ? value.trim() : '')
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const requestsByIp = new Map()
const tooManyRequests = (ip) => {
    const now = Date.now()
    for (const [key, entry] of requestsByIp) {
        if (now - entry.start > HOUR_MS)
            requestsByIp.delete(key)
    }
    const entry = requestsByIp.get(ip) ?? { start: now, count: 0 }
    entry.count += 1
    requestsByIp.set(ip, entry)
    return entry.count > IP_LIMIT
}

// The form is open to everyone; a valid sign-in links the request to the account.
const signedInUser = async (req) => {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer'))
        return null
    try {
        const decoded = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET)
        return decoded.scope ? null : await User.findById(decoded.id).select('_id')
    } catch (error) {
        return null
    }
}

const notify = async (request) => {
    const rows = [
        ['Request', request.id],
        ['Patient', request.patientName],
        ['Medicine', request.medicine],
        ['Disease and diagnosis', request.diagnosis],
        ['Patient country', request.country],
        ['Email', request.email],
        ['Phone', request.phone ?? '-'],
        ['Signed in', request.user ? 'Yes' : 'No']
    ]
    try {
        await sendEmail({
            to: ONITO_EMAIL,
            replyTo: request.email,
            subject: `RxScout request: ${request.medicine} for ${request.patientName}`.replace(/[\r\n]+/g, ' '),
            text: rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
            html: `<table>${rows.map(([label, value]) => `<tr><td><b>${escapeHtml(label)}</b></td><td>${escapeHtml(value)}</td></tr>`).join('')}</table>`
        })
    } catch (error) {
        console.error('RxScout email failed:', error.response?.data ?? error.message)
    }
}

//  @desc    Ask ONITO to source a hard-to-find medicine
//  @route   POST /api/medicine-requests
//  @access  Public
const submitMedicineRequest = asyncHandler(async (req, res) => {
    const { patientName, medicine, diagnosis, country, email, phone, agreeTerms, agreeSelfPay, website } = req.body

    // a field people never see: only bots fill it
    if (website) {
        res.status(201).json({})
        return
    }

    if (tooManyRequests(req.ip)) {
        res.status(429)
        throw new Error(TOO_MANY)
    }

    if (!text(patientName, 100) || !text(medicine, 200) || !text(diagnosis, 1000) || !text(country, 60) ||
        !text(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(email)) || /[\r\n]/.test(email) ||
        (phone !== undefined && phone !== null && phone !== '' && !text(phone, 30))) {
        res.status(400)
        throw new Error('Please fill in all fields correctly')
    }

    if (agreeTerms !== true || agreeSelfPay !== true) {
        res.status(400)
        throw new Error('Please agree to both terms to submit')
    }

    const sentToday = await MedicineRequest.countDocuments({ email: clean(email).toLowerCase(), createdAt: { $gt: new Date(Date.now() - DAY_MS) } })
    if (sentToday >= EMAIL_LIMIT) {
        res.status(429)
        throw new Error(TOO_MANY)
    }

    const user = await signedInUser(req)
    const now = new Date()
    const request = await MedicineRequest.create({
        user: user?._id,
        patientName: clean(patientName),
        medicine: clean(medicine),
        diagnosis: clean(diagnosis),
        country: clean(country),
        email: clean(email).toLowerCase(),
        phone: clean(phone) || undefined,
        agreedToTerms: now,
        agreedToSelfPay: now
    })

    await notify(request)

    res.status(201).json({ id: request.id })
})

module.exports = {
    submitMedicineRequest
}
