# NYV Payments Setup

## Local test setup

1. Copy `.env.example` to `.env`.
2. In the Razorpay Dashboard, switch to Test Mode and add the test Key ID and Key Secret to `.env`.
3. Configure SMTP credentials in `.env` so successful paid bookings can be emailed to `nyvsolutions94@gmail.com`. For Gmail, use an App Password, not your normal account password.
4. Run `npm install`, then `npm run dev`.
5. Open `http://localhost:3000`. Do not open `index.html` directly from disk; payment requests need the local server.
6. Make a test payment with a Razorpay test payment method. Switch to live keys only after testing and deploying the server and site over HTTPS.

## Security notes

- Keep `.env` private. Never add Razorpay secrets or SMTP passwords to `index.html` or share them in chat.
- The server recalculates the route fare, creates the Razorpay order, verifies the payment signature, and only then sends the booking notification email.
- Payment preferences are displayed in the slip and email. Razorpay Checkout provides the available online methods; availability depends on your Razorpay account configuration.
- Current estimate rates are configured in `server.js`: Hatchback INR 12/km (INR 500 minimum), Sedan INR 15/km (INR 650 minimum), SUV INR 20/km (INR 900 minimum), and Luxury INR 32/km (INR 1,500 minimum). Confirm these business rates before enabling live payments.
- The email notice is sent only after payment verification. If SMTP is not configured, payment verification can succeed but the notification email will not be sent.