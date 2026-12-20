const axios = require('axios')

// Gmail API over HTTPS. Render's free plan blocks outbound SMTP, so mail
// goes through Google's REST endpoints instead of nodemailer/SMTP.
const getAccessToken = async () => {
    const response = await axios.post('https://oauth2.googleapis.com/token', new URLSearchParams({
        client_id: process.env.GMAIL_CLIENT_ID,
        client_secret: process.env.GMAIL_CLIENT_SECRET,
        refresh_token: process.env.GMAIL_REFRESH_TOKEN,
        grant_type: 'refresh_token'
    }).toString(), {
        headers: { "Content-Type": "application/x-www-form-urlencoded" }
    })
    return response.data.access_token
}

const sendEmail = async ({ to, subject, text, html, replyTo }) => {
    if (/[\r\n]/.test(to) || /[\r\n]/.test(subject) || /[\r\n]/.test(replyTo ?? '')) {
        throw new Error('Invalid email header')
    }
    const accessToken = await getAccessToken()
    const boundary = `onito-${Date.now()}`
    const message = [
        `From: ONITO <${process.env.GMAIL_USER}>`,
        `To: ${to}`,
        ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        '',
        text,
        `--${boundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        '',
        html,
        `--${boundary}--`
    ].join('\r\n')

    await axios.post('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
        { raw: Buffer.from(message).toString('base64url') },
        { headers: { "Content-Type": "application/json", "Authorization": `Bearer ${accessToken}` } })
}

module.exports = {
    sendEmail
}
