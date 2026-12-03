# NYV SOLUTIONS

Corporate ride booking site with server-calculated route estimates and Razorpay checkout.

## Features

- Location suggestions, date/time selection, and vehicle-specific fare estimates.
- Confirmation slip with ride and payment preference details.
- Razorpay order creation and signature/payment verification on the server.
- Booking email sent after a payment is verified and captured.
- Responsive static frontend served by the Node application.

## Local setup

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and set Razorpay Test Mode keys.
4. Configure SMTP credentials in `.env` for booking notifications.
5. Run `npm run dev` and open `http://localhost:3000`.

Do not open `index.html` directly from disk when testing checkout. The payment flow requires the local server.

## Configuration and deployment

See [PAYMENTS_SETUP.md](PAYMENTS_SETUP.md) for credential setup and testing. Keep `.env` private and never commit API secrets. Use Razorpay test credentials until checkout and email delivery are verified. Deploy the site and server over HTTPS before using live credentials.

Fare rates are currently estimates and are configured in `server.js`. Confirm business rates before accepting live payments.