const asyncHandler = require('express-async-handler')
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

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const toJson = (booking) => ({
    id: booking.id,
    patientName: booking.patient?.name,
    method: booking.method,
    returnService: booking.returnService,
    region: booking.region,
    price: booking.price,
    status: booking.status,
    createdAt: booking.createdAt
})

//  @desc    Book a report collection for the current patient
//  @route   POST /api/collection
//  @access  Private
const bookCollection = asyncHandler(async (req, res) => {
    if (!req.patient) {
        res.status(400)
        throw new Error('Patient not found')
    }

    if (tooManyBookings(req.ip)) {
        res.status(429)
        throw new Error('Too many bookings. Please try again later.')
    }

    const { name, email, phone, address, method, returnService } = req.body
    if (!text(name, 100) || !text(email, 254) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(email)) ||
        !address || typeof address !== 'object' ||
        !text(address.line1, 200) || !optionalText(address.line2, 200) || !text(address.city, 100) ||
        !text(address.country, 60) || !/^[A-Za-z0-9 -]{3,12}$/.test(clean(address.postcode)) ||
        !optionalText(phone, 25) || (clean(phone) && !/^\+\d{1,4} ?\d{6,14}$/.test(clean(phone))) ||
        !['pickup', 'post'].includes(method) || typeof returnService !== 'boolean') {
        res.status(400)
        throw new Error('Please fill in all fields correctly')
    }

    const region = regionFor(address)
    if (method === 'pickup' && region !== 'delhi') {
        res.status(400)
        throw new Error('Pickup is only available in Delhi')
    }

    const bookedToday = await CollectionBooking.countDocuments({ user: req.user._id, createdAt: { $gt: new Date(Date.now() - DAY_MS) } })
    if (bookedToday >= DAILY_LIMIT) {
        res.status(429)
        throw new Error('Too many bookings. Please try again later.')
    }

    const booking = await CollectionBooking.create({
        user: req.user._id,
        patient: req.patient._id,
        name: clean(name),
        email: clean(email),
        phone: clean(phone) || undefined,
        address: {
            line1: clean(address.line1),
            line2: clean(address.line2) || undefined,
            city: clean(address.city),
            postcode: clean(address.postcode).toUpperCase(),
            country: clean(address.country)
        },
        method,
        returnService,
        region,
        price: PRICES[method][region][returnService ? 1 : 0]
    })

    const rows = [
        ['Booking', booking.id],
        ['Patient', req.patient.name],
        ['Account', `${req.user.name} <${req.user.email}>`],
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
            subject: `New report collection: ${booking.method === 'pickup' ? 'Pickup' : 'Post'}, Rs ${booking.price}`,
            text: rows.map(([label, value]) => `${label}: ${value}`).join('\n'),
            html: `<table>${rows.map(([label, value]) => `<tr><td><b>${escapeHtml(label)}</b></td><td>${escapeHtml(value)}</td></tr>`).join('')}</table>`
        })
    } catch (error) {
        console.error('Collection booking email failed:', error.response?.data ?? error.message)
    }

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

const bookingsByIp = new Map()
const tooManyBookings = (ip) => {
    const now = Date.now()
    for (const [key, entry] of bookingsByIp) {
        if (now - entry.start > HOUR_MS)
            bookingsByIp.delete(key)
    }
    const entry = bookingsByIp.get(ip) ?? { start: now, count: 0 }
    entry.count += 1
    bookingsByIp.set(ip, entry)
    return entry.count > IP_LIMIT
}

module.exports = {
    bookCollection,
    getCollections
}
