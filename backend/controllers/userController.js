const jwt = require('jsonwebtoken')
const bcrypt = require('bcryptjs')
const crypto = require('crypto')
const asyncHandler = require('express-async-handler')
const User = require('../models/userModel')

const Patient = require('../models/patientModel')
const { sendEmail } = require('../services/emailService')

const RESET_EXPIRY_MS = 60 * 60 * 1000
const RESET_RESEND_MS = 60 * 1000
const RESET_DAILY_LIMIT = 5
const RESET_IP_LIMIT = 10
const LOGIN_LIMIT = 10
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LOGIN_ACCOUNT_LIMIT = 30
const MIN_PASSWORD = 6
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const RESET_SENT_MESSAGE = 'If an account exists for that email, we have sent a reset link.'

//  @desc    Register user
//  @route   POST /api/users
//  @access  Public
const registerUser = asyncHandler(async (req, res) => {
    const { name, email, password, role, signupToken } = req.body

    // Form validation
    if(!name || !email || !password || typeof email !== 'string' || typeof password !== 'string') {
        res.status(400)
        throw new Error("Please add all fields")
    }
    if (password.length < MIN_PASSWORD) {
        res.status(400)
        throw new Error('Password must be at least 6 characters')
    }
    if (signupToken)
        return registerDependent(req, res)

    // Check if user exists
    const userExists = await User.findOne({email})
    if (userExists) {
        res.status(400)
        throw new Error('User already exists')
    }
    // Hash password
    const salt = await bcrypt.genSalt(10)
    const hashedPassword = await bcrypt.hash(password, salt)
    let user = null
    if (role == 'doctor') {
        user = await User.create({
            name,
            email,
            password: hashedPassword,
            roles: ['patient','doctor']
        })
    }
    else {
        user = await User.create({
            name,
            email,
            password: hashedPassword
        })
    }
    // Create user
    

    if(user) {
        const patient = await Patient.create({
            name: user.name,
            dependent: false,
            root: true,
            users: [user.id]
        })
        if (patient) {
            res.status(201).json({
                _id: user.id,
                name: user.name,
                email: user.email,
                token: generateToken(user._id,patient._id),
                roles: user.roles,
                patientId: patient._id
            })
        } else {
            res.status(400)
            throw new Error('Unable to create patient profile')
        }
    } else {
        res.status(400)
        throw new Error('Invalid user data')
    }

})

const findSignupProfile = (token) => typeof token === 'string' && token
    ? { signupHash: hashToken(token), signupExpires: { $gt: new Date() }, dependent: true, root: false }
    : null

//  @desc    Get whose profile a sign-up link is for
//  @route   POST /api/users/signup-link
//  @access  Public
const getSignupProfile = asyncHandler(async (req, res) => {
    const filter = findSignupProfile(req.body.signupToken)
    const patient = filter && await Patient.findOne(filter)
    if (!patient) {
        res.status(400)
        throw new Error('This sign-up link is invalid or has expired')
    }
    res.status(200).json({ name: patient.name })
})

// Turns a dependent's profile into their own account. Everyone who had access keeps it.
const registerDependent = async (req, res) => {
    const { name, email, password, signupToken } = req.body
    if (![name, email, password].every((field) => typeof field === 'string' && field.trim())) {
        res.status(400)
        throw new Error('Please add all fields')
    }
    const filter = findSignupProfile(signupToken)
    if (!filter || !await Patient.exists(filter)) {
        res.status(400)
        throw new Error('This sign-up link is invalid or has expired')
    }
    if (await User.findOne({ email: email.trim() }).collation({ locale: 'en', strength: 2 })) {
        res.status(400)
        throw new Error('This email already has an account. Use a different email')
    }

    const user = await User.create({ name: name.trim(), email: email.trim(), password: await bcrypt.hash(password, 10) })
    // Matching on the hash and clearing it in one update makes the link single-use.
    // Login looks for the user first in the list, so they go before everyone else.
    const patient = await Patient.findOneAndUpdate(filter, {
        $push: { users: { $each: [user._id], $position: 0 } },
        $set: { dependent: false, root: true },
        $unset: { signupHash: '', signupExpires: '' }
    }, { new: true }).catch(() => null)
    if (!patient) {
        await User.deleteOne({ _id: user._id })
        res.status(400)
        throw new Error('This sign-up link is invalid or has expired')
    }
    res.status(201).json({
        _id: user.id,
        name: user.name,
        email: user.email,
        token: generateToken(user._id, patient._id),
        roles: user.roles,
        patientId: patient._id
    })
}

//  @desc    Authenticate a user
//  @route   POST /api/users/login
//  @access  Public
const loginUser = asyncHandler(async (req, res) => {
    
    // Form validation
    const { email, password } = req.body
    if(!email || !password || typeof email !== 'string' || typeof password !== 'string') {
        res.status(400)
        throw new Error("Please add all fields")
    }
    if (tooManyLogins(email, req.ip)) {
        res.status(429)
        throw new Error('Too many login attempts. Try again later or reset your password')
    }

    // Check for user email
    const user = await User.findOne({email})
    
    // Password check
    if(user && (await bcrypt.compare(password, user.password))) {
        forgetLogin(email, req.ip)
        const patient = await Patient.findOne({users:user.id, root: true, "users.0":user.id})
        if (patient) {
            res.status(200).json({
                _id: user.id,
                name: user.name,
                email: user.email,
                token: generateToken(user._id, patient._id),
                roles: user.roles,
                patientId: patient._id
            }) 
        }
        else {
            res.status(401)
            throw new Error('Invalid patient credentials')
        }
        
    } else {
        res.status(400)
        throw new Error('Invalid credentials')  
    }
})

//  @desc    Get user data
//  @route   GET /api/users/me
//  @access  Private
const getMe = asyncHandler(async (req, res) => {
    const salt = await bcrypt.genSalt(10)
    res.status(200).json(
        {
            _id: req.user.id,
            name: req.user.name,
            email: req.user.email,
            roles: req.user.roles,
            patientId: req.patient._id
        }
    )
})

//  @desc    Email a one-time password reset link
//  @route   POST /api/users/forgot-password
//  @access  Public
const forgotPassword = asyncHandler(async (req, res) => {
    const { email } = req.body
    if (!email || typeof email !== 'string') {
        res.status(400)
        throw new Error('Please add an email')
    }

    // Every limit gives the same reply as success, so emails can't be probed.
    if (tooManyResetRequests(req.ip)) {
        res.status(200).json({ message: RESET_SENT_MESSAGE })
        return
    }

    const user = await User.findOne({ email: email.trim() })
    if (!user) {
        res.status(200).json({ message: RESET_SENT_MESSAGE })
        return
    }

    const now = Date.now()
    const sentRecently = user.resetPasswordExpires &&
        user.resetPasswordExpires.getTime() - RESET_EXPIRY_MS + RESET_RESEND_MS > now
    const newDay = !user.resetPasswordCountResetAt || now - user.resetPasswordCountResetAt.getTime() > DAY_MS
    const sentToday = newDay ? 0 : (user.resetPasswordCount ?? 0)
    if (sentRecently || sentToday >= RESET_DAILY_LIMIT) {
        res.status(200).json({ message: RESET_SENT_MESSAGE })
        return
    }

    const token = crypto.randomBytes(32).toString('hex')
    await User.updateOne({ _id: user._id }, {
        $set: {
            resetPasswordHash: hashToken(token),
            resetPasswordExpires: new Date(now + RESET_EXPIRY_MS),
            resetPasswordCount: sentToday + 1,
            resetPasswordCountResetAt: newDay ? new Date(now) : user.resetPasswordCountResetAt
        }
    })

    const link = `${process.env.FRONTEND_URL}/#/reset-password?token=${token}`
    try {
        await sendEmail({
            to: user.email,
            subject: 'Reset your ONITO password',
            text: `Use this link to set a new ONITO password. It works once and expires in 1 hour.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
            html: `<p>Use this link to set a new ONITO password. It works once and expires in 1 hour.</p><p><a href="${link}">Reset password</a></p><p>If you didn't ask for this, you can ignore this email.</p>`
        })
    } catch (error) {
        console.error('Password reset email failed:', error.response?.data ?? error.message)
    }

    res.status(200).json({ message: RESET_SENT_MESSAGE })
})

//  @desc    Set a new password with a reset link
//  @route   POST /api/users/reset-password
//  @access  Public
const resetPassword = asyncHandler(async (req, res) => {
    const { token, password } = req.body
    if (!token || typeof token !== 'string' || !password || typeof password !== 'string') {
        res.status(400)
        throw new Error('Please add all fields')
    }
    if (password.length < MIN_PASSWORD) {
        res.status(400)
        throw new Error('Password must be at least 6 characters')
    }

    const salt = await bcrypt.genSalt(10)
    const hashedPassword = await bcrypt.hash(password, salt)

    // Matching on the hash and clearing it in one update makes the link single-use.
    const user = await User.findOneAndUpdate(
        { resetPasswordHash: hashToken(token), resetPasswordExpires: { $gt: new Date() } },
        {
            $set: { password: hashedPassword, passwordChangedAt: new Date() },
            $unset: { resetPasswordHash: '', resetPasswordExpires: '' }
        }
    )
    if (!user) {
        res.status(400)
        throw new Error('This reset link is invalid or has expired')
    }
    loginsByAccount.delete(accountKey(user.email))

    res.status(200).json({ message: 'Password updated' })
})

// Login attempts per account, kept in memory: resets when the server restarts.
// One visitor is stopped early, so guessing does not lock the owner out until the account limit.
const loginsByAccount = new Map()
const accountKey = (email) => email.trim().toLowerCase()

const tooManyLogins = (email, ip) => {
    const now = Date.now()
    // Accounts are in order of their first attempt, so the oldest come first.
    for (const [key, entry] of loginsByAccount) {
        if (now - entry.start <= HOUR_MS) break
        loginsByAccount.delete(key)
    }
    const key = accountKey(email)
    const account = loginsByAccount.get(key) ?? { start: now, count: 0, visitors: new Map() }
    let visitor = account.visitors.get(ip)
    if (!visitor || now - visitor.start > LOGIN_WINDOW_MS)
        visitor = { start: now, count: 0 }
    if (visitor.count >= LOGIN_LIMIT || account.count >= LOGIN_ACCOUNT_LIMIT)
        return true
    // Counted before the password is checked, so requests sent together can't slip through.
    visitor.count++
    account.count++
    account.visitors.set(ip, visitor)
    loginsByAccount.set(key, account)
    return false
}

const forgetLogin = (email, ip) => {
    const account = loginsByAccount.get(accountKey(email))
    if (!account) return
    account.count--
    account.visitors.delete(ip)
}

// Requests per IP in the last hour, kept in memory: resets when the server restarts.
const resetRequestsByIp = new Map()
const tooManyResetRequests = (ip) => {
    const now = Date.now()
    for (const [key, entry] of resetRequestsByIp) {
        if (now - entry.start > HOUR_MS)
            resetRequestsByIp.delete(key)
    }
    const entry = resetRequestsByIp.get(ip) ?? { start: now, count: 0 }
    entry.count++
    resetRequestsByIp.set(ip, entry)
    return entry.count > RESET_IP_LIMIT
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex')

//  Generate JWT
const generateToken = (id,pid) => {
    return jwt.sign({ id,pid }, process.env.JWT_SECRET, {
        expiresIn: '24h',
    })
}
const generateTokenUserOnly = (id) => {
    return jwt.sign({ id }, process.env.JWT_SECRET, {
        expiresIn: '24h',
    })
}

module.exports = {
    registerUser,
    getSignupProfile,
    loginUser,
    getMe,
    forgotPassword,
    resetPassword,
}