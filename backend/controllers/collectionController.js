const asyncHandler = require('express-async-handler')
const mongoose = require('mongoose')
const CollectionBooking = require('../models/collectionBookingModel')
const { sendEmail } = require('../services/emailService')

const PRICES = {
    pickup: { delhi: [500, 750] },
    post: { delhi: [500, 1000], india: [500, 1000], international: [5000, 10000] }
}
const DAILY_LIMIT = 5
const IP_LIMIT = 10
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const TOO_MANY = 'Too many requests. Please try again later.'
// While collections are being tested on production: no emails to ONITO and no booking limits.
const TESTING = false

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max
const optionalText = (value, max) => value === undefined || value === null || value === '' || text(value, max)
const clean = (value) => (typeof value === 'string' ? value.trim() : '')

const isIndia = (country) => clean(country).toLowerCase() === 'india'
const isDelhiPincode = (postcode) => /^1100(0[1-9]|[1-9]\d)$/.test(clean(postcode))

const regionFor = (address) => {
    if (!isIndia(address.country))
        return 'international'
    return isDelhiPincode(address.postcode) ? 'delhi' : 'india'
}

const priceFor = (method, region, returnService) => PRICES[method][region][returnService ? 1 : 0]

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// Checks the contact and address fields and returns them cleaned, or null.
// Pickup needs a full address; post only needs the country the reports are sent from.
const parseDetails = (body, method) => {
    const { name, email, phone, address } = body
    if (!text(name, 100) || !text(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(email)) ||
        !optionalText(phone, 25) || (clean(phone) && !/^\+\d{1,4} ?\d{6,14}$/.test(clean(phone))) ||
        !address || typeof address !== 'object' || !text(address.country, 60))
        return null
    const details = { name: clean(name), email: clean(email), phone: clean(phone) || undefined }
    if (method === 'post')
        return { ...details, address: { country: clean(address.country) } }
    if (!text(address.line1, 200) || !optionalText(address.line2, 200) || !text(address.city, 100) ||
        !/^[A-Za-z0-9 -]{3,12}$/.test(clean(address.postcode)))
        return null
    return {
        ...details,
        address: {
            line1: clean(address.line1),
            line2: clean(address.line2) || undefined,
            city: clean(address.city),
            postcode: clean(address.postcode).toUpperCase(),
            country: clean(address.country)
        }
    }
}

const toJson = (booking) => ({
    id: booking.id,
    patientName: booking.patient?.name,
    name: booking.name,
    email: booking.email,
    phone: booking.phone,
    address: booking.address,
    method: booking.method,
    returnService: booking.returnService,
    region: booking.region,
    price: booking.price,
    status: booking.status,
    createdAt: booking.createdAt
})

const notify = async (subject, booking, patientName, user) => {
    if (TESTING) {
        console.log(`${subject} (email paused for testing): ${booking.id}`)
        return
    }
    const rows = [
        ['Booking', booking.id],
        ['Patient', patientName],
        ['Account', `${user.name} <${user.email}>`],
        ['Name', booking.name],
        ['Email', booking.email],
        ['Phone', booking.phone ?? '-'],
        ['Address', [booking.address.line1, booking.address.line2, booking.address.city, booking.address.postcode, booking.address.country].filter((part) => part).join(', ')],
        ['Method', booking.method === 'pickup' ? 'Pickup in Delhi' : 'Post'],
        ['Return service', booking.returnService ? 'Yes' : 'No'],
        ['Price', `Rs ${booking.price}`]
    ]
    try {
        await sendEmail({
            to: process.env.GMAIL_USER,
            subject,
            text: rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
            html: `<table>${rows.map(([label, value]) => `<tr><td><b>${escapeHtml(label)}</b></td><td>${escapeHtml(value)}</td></tr>`).join('')}</table>`
        })
    } catch (error) {
        console.error('Collection email failed:', error.response?.data ?? error.message)
    }
}

// Finds a booking the user made that can still be changed.
const findOwnBooking = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        res.status(404)
        throw new Error('Collection not found')
    }
    const booking = await CollectionBooking.findOne({ _id: req.params.id, user: req.user._id }).populate('patient', 'name')
    if (!booking) {
        res.status(404)
        throw new Error('Collection not found')
    }
    return booking
}

const checkChangeable = (booking, res) => {
    if (booking.status !== 'booked') {
        res.status(400)
        throw new Error('This collection can no longer be changed')
    }
}

//  @desc    Book a report collection for the current patient
//  @route   POST /api/collection
//  @access  Private
const bookCollection = asyncHandler(async (req, res) => {
    if (!req.patient) {
        res.status(400)
        throw new Error('Patient not found')
    }

    if (tooManyRequests(req.ip)) {
        res.status(429)
        throw new Error(TOO_MANY)
    }

    const { method, returnService } = req.body
    const details = parseDetails(req.body, method)
    if (!details || !['pickup', 'post'].includes(method) || typeof returnService !== 'boolean') {
        res.status(400)
        throw new Error('Please fill in all fields correctly')
    }

    const region = regionFor(details.address)
    if (method === 'pickup' && region !== 'delhi') {
        res.status(400)
        throw new Error('Pickup is only available in Delhi')
    }

    const bookedToday = await CollectionBooking.countDocuments({ user: req.user._id, createdAt: { $gt: new Date(Date.now() - DAY_MS) } })
    if (!TESTING && bookedToday >= DAILY_LIMIT) {
        res.status(429)
        throw new Error(TOO_MANY)
    }

    const booking = await CollectionBooking.create({
        ...details,
        user: req.user._id,
        patient: req.patient._id,
        method,
        returnService,
        region,
        price: priceFor(method, region, returnService)
    })

    await notify(`New report collection: ${method === 'pickup' ? 'Pickup' : 'Post'}, Rs ${booking.price}`, booking, req.patient.name, req.user)

    booking.patient = req.patient
    res.status(201).json(toJson(booking))
})

//  @desc    List the user's report collection bookings
//  @route   GET /api/collection
//  @access  Private
const getCollections = asyncHandler(async (req, res) => {
    const bookings = await CollectionBooking.find({ user: req.user._id }).sort({ createdAt: -1 }).populate('patient', 'name')
    res.status(200).json(bookings.map(toJson))
})

//  @desc    Get one of the user's report collection bookings
//  @route   GET /api/collection/:id
//  @access  Private (booking owner only)
const getCollection = asyncHandler(async (req, res) => {
    const booking = await findOwnBooking(req, res)
    res.status(200).json(toJson(booking))
})

//  @desc    Change the contact details or address of a booking
//  @route   PUT /api/collection/:id
//  @access  Private (booking owner only, while booked)
const updateCollection = asyncHandler(async (req, res) => {
    if (tooManyRequests(req.ip)) {
        res.status(429)
        throw new Error(TOO_MANY)
    }

    const booking = await findOwnBooking(req, res)
    checkChangeable(booking, res)

    const details = parseDetails(req.body, booking.method)
    if (!details) {
        res.status(400)
        throw new Error('Please fill in all fields correctly')
    }

    const region = regionFor(details.address)
    if (booking.method === 'pickup' && region !== 'delhi') {
        res.status(400)
        throw new Error('Pickup is only available in Delhi')
    }

    booking.set({ name: details.name, email: details.email, region, price: priceFor(booking.method, region, booking.returnService) })
    booking.phone = details.phone
    booking.address = details.address
    await booking.save()

    await notify(`Report collection changed: Rs ${booking.price}`, booking, booking.patient?.name, req.user)

    res.status(200).json(toJson(booking))
})

//  @desc    Cancel a booking
//  @route   DELETE /api/collection/:id
//  @access  Private (booking owner only, while booked)
const cancelCollection = asyncHandler(async (req, res) => {
    if (tooManyRequests(req.ip)) {
        res.status(429)
        throw new Error(TOO_MANY)
    }

    const booking = await findOwnBooking(req, res)
    checkChangeable(booking, res)

    await CollectionBooking.deleteOne({ _id: booking._id })
    await notify('Report collection cancelled', booking, booking.patient?.name, req.user)

    res.status(200).json({ id: booking.id })
})

const requestsByIp = new Map()
const tooManyRequests = (ip) => {
    if (TESTING)
        return false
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

module.exports = {
    bookCollection,
    getCollections,
    getCollection,
    updateCollection,
    cancelCollection
}
