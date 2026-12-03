import "dotenv/config";
import crypto from "node:crypto";
import path from "node:path";
import {fileURLToPath} from "node:url";
import express from "express";
import rateLimit from "express-rate-limit";
import nodemailer from "nodemailer";
import Razorpay from "razorpay";

const app = express();
const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));
const sentNotifications = new Set();

const vehicles = {
    simple: {label: "Hatchback", rate: 12, minimum: 500},
    sedan: {label: "Sedan", rate: 15, minimum: 650},
    suv: {label: "SUV", rate: 20, minimum: 900},
    luxury: {label: "Luxury", rate: 32, minimum: 1500}
};

const paymentPreferences = new Set([
    "UPI",
    "Debit/Credit card",
    "Net Banking",
    "Wallet"
]);

app.disable("x-powered-by");

function httpError(status, message){
    const error = new Error(message);
    error.status = status;
    return error;
}

function text(value, label, maxLength = 200){
    if(typeof value !== "string" || !value.trim() || value.trim().length > maxLength)
        throw httpError(400, `Enter a valid ${label}.`);
    return value.trim();
}

function jsonResponseError(status, message){
    return {status, message};
}

async function fetchJson(url, timeoutMs = 9000){
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try{
        const response = await fetch(url, {
            signal: controller.signal,
            headers: {Accept: "application/json"}
        });
        const data = await response.json();
        if(!response.ok)
            throw httpError(502, data.message || "A location service is unavailable.");
        return data;
    }finally{
        clearTimeout(timeout);
    }
}

async function geocode(location){
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(location)}&limit=1&lang=en`;
    const result = await fetchJson(url);
    const feature = result.features && result.features[0];
    const coordinates = feature?.geometry?.coordinates;
    if(!feature || !Array.isArray(coordinates) || coordinates.length < 2)
        throw httpError(400, `Could not find the location: ${location}`);
    return {
        longitude: coordinates[0],
        latitude: coordinates[1]
    };
}

function straightLineKm(origin, destination){
    const radians = degrees => degrees * Math.PI / 180;
    const latitudeDelta = radians(destination.latitude - origin.latitude);
    const longitudeDelta = radians(destination.longitude - origin.longitude);
    const value = Math.sin(latitudeDelta / 2) ** 2
        + Math.cos(radians(origin.latitude)) * Math.cos(radians(destination.latitude))
        * Math.sin(longitudeDelta / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function calculateQuote(pickupValue, destinationValue, vehicleValue){
    const pickup = text(pickupValue, "pickup location");
    const destination = text(destinationValue, "destination");
    const vehicle = vehicles[vehicleValue];
    if(!vehicle)
        throw httpError(400, "Choose a valid vehicle type.");

    const [origin, destinationPoint] = await Promise.all([
        geocode(pickup),
        geocode(destination)
    ]);
    const directDistance = straightLineKm(origin, destinationPoint);
    if(directDistance < 0.1)
        throw httpError(400, "Pickup and destination must be different locations.");
    if(directDistance > 1000)
        throw httpError(400, "This booking route is longer than the supported 1,000 km limit.");

    let distanceKm;
    let durationSeconds;
    let routeSource;
    const coordinates = `${origin.longitude},${origin.latitude};${destinationPoint.longitude},${destinationPoint.latitude}`;
    try{
        const routeUrl = `https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=false`;
        const result = await fetchJson(routeUrl);
        const route = result.routes && result.routes[0];
        if(!route || !Number.isFinite(route.distance) || !Number.isFinite(route.duration))
            throw new Error("Driving route unavailable");
        distanceKm = route.distance / 1000;
        durationSeconds = route.duration;
        routeSource = "road route";
    }catch{
        distanceKm = directDistance * 1.3;
        durationSeconds = distanceKm / 40 * 3600;
        routeSource = "approximate route";
    }

    if(distanceKm <= 0 || distanceKm > 1500)
        throw httpError(400, "This booking route is outside the supported distance range.");

    const fareRupees = Math.ceil(Math.max(distanceKm * vehicle.rate, vehicle.minimum) / 10) * 10;
    return {
        pickup,
        destination,
        vehicleType: vehicleValue,
        vehicleLabel: vehicle.label,
        distanceKm: Number(distanceKm.toFixed(2)),
        durationSeconds: Math.round(durationSeconds),
        routeSource,
        ratePerKm: vehicle.rate,
        minimumFare: vehicle.minimum,
        fareRupees,
        amountPaise: fareRupees * 100
    };
}

function getRazorpay(){
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if(!keyId || !keySecret || keyId.includes("replace_me") || keySecret.includes("replace_me"))
        throw httpError(503, "Razorpay is not configured. Add your test keys to the local .env file.");
    return new Razorpay({key_id: keyId, key_secret: keySecret});
}

function safeNote(value, maxLength = 250){
    return String(value || "").trim().slice(0, maxLength);
}

function validateBooking(body){
    const name = text(body.name, "name", 100);
    const phone = text(body.phone, "phone number", 25);
    if(!/^[+\d()\s.-]{7,25}$/.test(phone) || phone.replace(/\D/g, "").length < 7)
        throw httpError(400, "Enter a valid phone number.");
    const pickupDate = text(body.pickupDate, "pickup date", 10);
    const pickupTime = text(body.pickupTime, "pickup time", 5);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || !/^\d{2}:\d{2}$/.test(pickupTime))
        throw httpError(400, "Enter a valid pickup date and time.");
    const pickupTimestamp = Date.parse(`${pickupDate}T${pickupTime}:00+05:30`);
    if(!Number.isFinite(pickupTimestamp) || pickupTimestamp < Date.now())
        throw httpError(400, "Pickup date and time must be in the future.");
    const paymentPreference = text(body.paymentPreference, "payment preference", 40);
    if(!paymentPreferences.has(paymentPreference))
        throw httpError(400, "Choose a valid payment preference.");
    return {
        name,
        phone,
        pickupDate,
        pickupTime,
        paymentPreference,
        email: safeNote(body.email, 120)
    };
}

function emailConfiguration(){
    const {SMTP_HOST, SMTP_USER, SMTP_PASS} = process.env;
    if(!SMTP_HOST || !SMTP_USER || !SMTP_PASS || SMTP_PASS.includes("your-16-character"))
        return null;
    return {
        host: SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 465),
        secure: process.env.SMTP_SECURE !== "false",
        auth: {user: SMTP_USER, pass: SMTP_PASS}
    };
}

async function sendBookingEmail(order, payment){
    if(sentNotifications.has(order.id))
        return true;
    const smtp = emailConfiguration();
    if(!smtp)
        return false;

    const notes = order.notes || {};
    const details = [
        `Customer name: ${notes.customer_name || "Not provided"}`,
        `Phone: ${notes.phone || "Not provided"}`,
        `Pickup: ${notes.pickup || "Not provided"}`,
        `Destination: ${notes.destination || "Not provided"}`,
        `Pickup date: ${notes.pickup_date || "Not provided"}`,
        `Pickup time: ${notes.pickup_time || "Not provided"}`,
        `Vehicle: ${notes.vehicle || "Not provided"}`,
        `Payment preference: ${notes.payment_preference || "Not provided"}`,
        `Distance: ${notes.distance_km || "Not provided"} km (${notes.route_source || "route unavailable"})`,
        `Amount paid: INR ${(payment.amount / 100).toLocaleString("en-IN")}`,
        `Razorpay order ID: ${order.id}`,
        `Razorpay payment ID: ${payment.id}`
    ].join("\n");

    const transporter = nodemailer.createTransport(smtp);
    await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: process.env.BOOKING_EMAIL || "nyvsolutions94@gmail.com",
        subject: `Paid ride booking: ${notes.pickup || "Pickup"} to ${notes.destination || "Destination"}`,
        text: details
    });
    sentNotifications.add(order.id);
    return true;
}

const paymentLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false
});

app.post("/api/estimate", express.json({limit: "20kb"}), async (request, response) => {
    try{
        const quote = await calculateQuote(request.body.pickup, request.body.destination, request.body.vehicleType);
        response.json(quote);
    }catch(error){
        response.status(error.status || 502).json({error: error.message || "Could not calculate this trip."});
    }
});

app.post("/api/create-order", paymentLimiter, express.json({limit: "20kb"}), async (request, response) => {
    try{
        const booking = validateBooking(request.body);
        const quote = await calculateQuote(request.body.pickup, request.body.destination, request.body.vehicleType);
        const razorpay = getRazorpay();
        const receipt = `nyv_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
        const order = await razorpay.orders.create({
            amount: quote.amountPaise,
            currency: "INR",
            receipt,
            notes: {
                customer_name: safeNote(booking.name),
                phone: safeNote(booking.phone),
                pickup: safeNote(quote.pickup),
                destination: safeNote(quote.destination),
                pickup_date: booking.pickupDate,
                pickup_time: booking.pickupTime,
                vehicle: quote.vehicleLabel,
                payment_preference: booking.paymentPreference,
                distance_km: String(quote.distanceKm),
                route_source: quote.routeSource
            }
        });
        response.status(201).json({
            keyId: process.env.RAZORPAY_KEY_ID,
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            quote
        });
    }catch(error){
        console.error("Razorpay order creation failed:", error.message);
        response.status(error.status || 502).json({error: error.message || "Could not create a payment order."});
    }
});

app.post("/api/verify-payment", paymentLimiter, express.json({limit: "10kb"}), async (request, response) => {
    try{
        const orderId = text(request.body.razorpay_order_id, "Razorpay order ID", 100);
        const paymentId = text(request.body.razorpay_payment_id, "Razorpay payment ID", 100);
        const signature = text(request.body.razorpay_signature, "payment signature", 128);
        const secret = process.env.RAZORPAY_KEY_SECRET;
        if(!secret)
            throw httpError(503, "Razorpay verification is not configured.");

        const expected = crypto.createHmac("sha256", secret)
            .update(`${orderId}|${paymentId}`)
            .digest("hex");
        const expectedBuffer = Buffer.from(expected, "hex");
        const receivedBuffer = /^[a-f\d]{64}$/i.test(signature)
            ? Buffer.from(signature, "hex")
            : Buffer.alloc(0);
        if(receivedBuffer.length !== expectedBuffer.length
            || !crypto.timingSafeEqual(receivedBuffer, expectedBuffer))
            throw httpError(400, "Payment verification failed. Please contact support before retrying.");

        const razorpay = getRazorpay();
        const [order, initialPayment] = await Promise.all([
            razorpay.orders.fetch(orderId),
            razorpay.payments.fetch(paymentId)
        ]);
        if(initialPayment.order_id !== orderId
            || initialPayment.amount !== order.amount
            || initialPayment.currency !== "INR")
            throw httpError(400, "Payment details do not match this booking.");

        let payment = initialPayment;
        if(payment.status === "authorized")
            payment = await razorpay.payments.capture(paymentId, order.amount, "INR");
        if(payment.status !== "captured")
            throw httpError(409, "Payment has not been captured yet. Please wait or contact support.");

        let emailSent = false;
        try{
            emailSent = await sendBookingEmail(order, payment);
        }catch(error){
            console.error("Paid booking email failed:", error.message);
        }
        response.json({success: true, paymentId: payment.id, emailSent});
    }catch(error){
        console.error("Razorpay payment verification failed:", error.message);
        response.status(error.status || 502).json({error: error.message || "Could not verify the payment."});
    }
});

app.get("/api/health", (request, response) => {
    response.json({
        ok: true,
        razorpayConfigured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
        bookingEmailConfigured: Boolean(emailConfiguration())
    });
});

app.get("/", (request, response) => response.sendFile(path.join(root, "index.html")));

const publicAssets = new Set([
    "Logo.png",
    "Honda-city.png",
    "maruti-suzuki.png",
    "toyota-fortuner.png",
    "terms.html"
]);

app.get("/:asset", (request, response, next) => {
    if(!publicAssets.has(request.params.asset))
        return next();
    response.sendFile(path.join(root, request.params.asset));
});

app.use("/api", (request, response) => response.status(404).json({error: "API route not found."}));
app.use((error, request, response, next) => {
    console.error("Unhandled server error:", error.message);
    if(response.headersSent)
        return next(error);
    response.status(500).json({error: "An unexpected server error occurred."});
});

app.listen(port, () => {
    console.log(`NYV booking app running at http://localhost:${port}`);
});