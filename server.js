require("dotenv").config();
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");

const app = express();
app.use(express.json({ limit: "25mb" }));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins.length > 0 ? allowedOrigins : false,
  })
);

const PORT = process.env.PORT || 8080;
const SUBSCRIPTION_PRICE_PAISE = parseInt(process.env.SUBSCRIPTION_PRICE_PAISE || "9900", 10);
const FREE_TRIAL_LIMIT = 3;

// Replace with PostgreSQL / MongoDB / Firestore in production
const jobs = new Map();
const subscriptions = new Map(); // userId -> { active, orderId, periodStartMs, periodEndMs, autoRenew }
const otpStore = new Map(); // target -> { hash, expiresAt }

function isValidProviderConfigured() {
  return Boolean(process.env.AI_PROVIDER_BASE_URL && process.env.AI_PROVIDER_API_KEY);
}

function getSuccessfulTextVideoCount(userId) {
  let count = 0;
  for (const job of jobs.values()) {
    if (job.userId === userId && job.type === "TEXT_TO_VIDEO" && job.status === "SUCCESS") {
      count += 1;
    }
  }
  return count;
}

function hasActiveSubscription(userId) {
  const sub = subscriptions.get(userId);
  return Boolean(sub && sub.active && sub.periodEndMs > Date.now());
}

// 1. Health Check
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    provider: isValidProviderConfigured() ? process.env.AI_PROVIDER_NAME || "configured" : "unconfigured",
    version: "1.0.0",
  });
});

// 2. Text to Video (3 successful free trials, then ₹99/month verified subscription)
app.post("/generate-text-video", async (req, res) => {
  const { userId, prompt, style, durationSeconds, aspectRatio } = req.body || {};
  if (!userId || typeof prompt !== "string" || prompt.trim().length < 6) {
    return res.status(400).json({ error: "userId and a descriptive prompt (min 6 chars) are required." });
  }

  const used = getSuccessfulTextVideoCount(userId);
  if (!hasActiveSubscription(userId) && used >= FREE_TRIAL_LIMIT) {
    return res.status(402).json({
      error: "Free trial limit (3 successful videos) reached. Please subscribe for ₹99/month.",
      freeTrialsUsed: used,
      freeTrialsMax: FREE_TRIAL_LIMIT,
    });
  }

  if (!isValidProviderConfigured()) {
    return res.status(503).json({
      error: "AI video provider is not configured on the server. Set AI_PROVIDER_BASE_URL and AI_PROVIDER_API_KEY in backend .env.",
    });
  }

  const jobId = `txt_${crypto.randomUUID()}`;
  const job = {
    jobId,
    userId,
    title: prompt.trim().slice(0, 36),
    type: "TEXT_TO_VIDEO",
    prompt: prompt.trim(),
    style: style || "Cinematic",
    durationSeconds: Number(durationSeconds) || 5,
    aspectRatio: aspectRatio || "9:16",
    status: "PROCESSING",
    progressPercent: 10,
    videoUrl: null,
    thumbnailUrl: null,
    error: null,
    createdAt: Date.now(),
  };
  jobs.set(jobId, job);

  // Forward to your configured AI video generation provider API here.
  // Update jobs.get(jobId) to status="SUCCESS" with videoUrl ONLY when the real provider completes.
  // Failed jobs MUST set status="FAILED" so they do not consume free trials.
  return res.status(202).json({
    jobId,
    status: "PROCESSING",
    provider: process.env.AI_PROVIDER_NAME || "configured",
    message: "Job accepted by backend.",
  });
});

// 3. Photo to Video (FREE FOREVER — no subscription gate)
app.post("/generate-photo-video", async (req, res) => {
  const { userId, imageBase64List, prompt, transition, durationSeconds, aspectRatio } = req.body || {};
  if (!userId || !Array.isArray(imageBase64List) || imageBase64List.length === 0) {
    return res.status(400).json({ error: "userId and at least one image are required." });
  }
  if (!isValidProviderConfigured()) {
    return res.status(503).json({
      error: "AI photo-to-video provider is not configured on the server. On-device rendering remains available in the app.",
    });
  }

  const jobId = `img_${crypto.randomUUID()}`;
  jobs.set(jobId, {
    jobId,
    userId,
    title: `Photo Video (${imageBase64List.length} photos)`,
    type: "PHOTO_TO_VIDEO",
    prompt: typeof prompt === "string" ? prompt.trim() : "",
    transition: transition || "Fade",
    durationSeconds: Number(durationSeconds) || 10,
    aspectRatio: aspectRatio || "9:16",
    status: "PROCESSING",
    progressPercent: 10,
    videoUrl: null,
    thumbnailUrl: null,
    error: null,
    createdAt: Date.now(),
  });

  return res.status(202).json({
    jobId,
    status: "PROCESSING",
    provider: process.env.AI_PROVIDER_NAME || "configured",
    message: "Photo-to-Video job accepted.",
  });
});

// 4. AI Photo Edit (FREE FOREVER)
app.post("/edit-photo", async (req, res) => {
  const { userId, imageBase64, prompt, filterName } = req.body || {};
  if (!userId || !imageBase64) {
    return res.status(400).json({ error: "userId and imageBase64 are required." });
  }
  if (!isValidProviderConfigured()) {
    return res.status(503).json({
      error: "AI photo editing provider is not configured on the server.",
    });
  }
  const jobId = `edit_${crypto.randomUUID()}`;
  jobs.set(jobId, {
    jobId,
    userId,
    title: `Edited Photo (${filterName || "AI"})`,
    type: "QUICK_EDIT",
    prompt: typeof prompt === "string" ? prompt : "",
    status: "PROCESSING",
    progressPercent: 10,
    videoUrl: null,
    thumbnailUrl: null,
    error: null,
    createdAt: Date.now(),
  });
  return res.status(202).json({ jobId, status: "PROCESSING", message: "Edit job queued." });
});

// 5. Video Status Polling
app.get("/video-status/:job_id", (req, res) => {
  const job = jobs.get(req.params.job_id);
  if (!job) {
    return res.status(404).json({ error: "Job not found." });
  }
  res.json({
    jobId: job.jobId,
    status: job.status,
    progressPercent: job.progressPercent,
    videoUrl: job.videoUrl,
    thumbnailUrl: job.thumbnailUrl,
    error: job.error,
  });
});

// 6. My Videos
app.get("/my-videos", (req, res) => {
  const userId = String(req.query.userId || "");
  if (!userId) return res.status(400).json({ error: "userId query parameter is required." });
  const list = Array.from(jobs.values())
    .filter((j) => j.userId === userId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((j) => ({
      id: j.jobId,
      title: j.title,
      type: j.type,
      videoUrl: j.videoUrl,
      thumbnailUrl: j.thumbnailUrl,
      status: j.status,
      createdAt: j.createdAt,
    }));
  res.json(list);
});

// 7. Subscription Status
app.get("/subscription-status", (req, res) => {
  const userId = String(req.query.userId || "");
  if (!userId) return res.status(400).json({ error: "userId query parameter is required." });
  const sub = subscriptions.get(userId);
  const active = hasActiveSubscription(userId);
  res.json({
    active,
    planName: active ? "Text to Video Monthly" : "Free",
    priceInr: SUBSCRIPTION_PRICE_PAISE / 100,
    freeTrialsUsed: getSuccessfulTextVideoCount(userId),
    freeTrialsMax: FREE_TRIAL_LIMIT,
    periodStartMs: sub?.periodStartMs || 0,
    periodEndMs: sub?.periodEndMs || 0,
    orderId: sub?.orderId || null,
    autoRenew: Boolean(sub?.autoRenew),
  });
});

// 8. Create ₹99 Monthly Subscription Order (Razorpay)
app.post("/create-subscription", async (req, res) => {
  const { userId, email, mobile } = req.body || {};
  if (!userId || !email) {
    return res.status(400).json({ error: "userId and email are required." });
  }
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    return res.status(503).json({
      error: "Razorpay credentials are not configured on the backend server.",
    });
  }

  try {
    const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const rzpRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: SUBSCRIPTION_PRICE_PAISE,
        currency: "INR",
        receipt: `veai_${Date.now()}`,
        notes: { userId, email, mobile: mobile || "" },
      }),
    });
    const order = await rzpRes.json();
    if (!rzpRes.ok || !order.id) {
      return res.status(502).json({ error: order.error?.description || "Razorpay order creation failed." });
    }
    return res.json({
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      razorpayKeyId: keyId,
      checkoutUrl: null,
    });
  } catch (err) {
    return res.status(502).json({ error: err.message || "Failed to contact Razorpay." });
  }
});

// 9. Verify Razorpay Payment Signature (HMAC-SHA256)
app.post("/verify-payment", (req, res) => {
  const { userId, orderId, paymentId, signature } = req.body || {};
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keySecret) {
    return res.status(503).json({ verified: false, message: "RAZORPAY_KEY_SECRET missing on server." });
  }
  if (!userId || !orderId || !paymentId || !signature) {
    return res.status(400).json({ verified: false, message: "Missing payment verification parameters." });
  }

  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(signature), "utf8");
  const valid = expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

  if (!valid) {
    return res.status(400).json({ verified: false, message: "Invalid payment signature. Access not unlocked." });
  }

  const start = Date.now();
  const end = start + 30 * 24 * 60 * 60 * 1000;
  subscriptions.set(userId, {
    active: true,
    orderId,
    paymentId,
    periodStartMs: start,
    periodEndMs: end,
    autoRenew: true,
  });

  return res.json({
    verified: true,
    message: "Payment verified! Text to Video PRO unlocked for 30 days.",
    periodStartMs: start,
    periodEndMs: end,
  });
});

// 10. Cancel Subscription Renewal
app.post("/cancel-subscription", (req, res) => {
  const { userId, orderId } = req.body || {};
  const sub = subscriptions.get(userId);
  if (!sub || sub.orderId !== orderId) {
    return res.status(404).json({ success: false, message: "Subscription not found." });
  }
  sub.autoRenew = false;
  sub.active = false;
  subscriptions.set(userId, sub);
  return res.json({ success: true, message: "Subscription cancelled successfully." });
});

// 11. OTP Endpoints (requires SMS/email provider integration)
app.post("/auth/request-otp", (req, res) => {
  const { target } = req.body || {};
  if (!target) return res.status(400).json({ success: false, message: "Target phone/email is required." });
  if (!process.env.OTP_PROVIDER_API_KEY) {
    return res.status(503).json({
      success: false,
      message: "OTP SMS/Email provider API key is not configured on the server.",
    });
  }
  const code = String(crypto.randomInt(100000, 999999));
  const hash = crypto.createHash("sha256").update(code).digest("hex");
  otpStore.set(String(target).trim(), { hash, expiresAt: Date.now() + 5 * 60 * 1000 });
  // Send `code` via your SMS/email provider here (never return OTP in response!).
  return res.json({ success: true, message: "OTP dispatched to your registered contact." });
});

app.post("/auth/verify-otp", (req, res) => {
  const { target, otp } = req.body || {};
  const record = otpStore.get(String(target || "").trim());
  if (!record || record.expiresAt < Date.now()) {
    return res.status(400).json({ success: false, message: "OTP expired or not requested." });
  }
  const hash = crypto.createHash("sha256").update(String(otp || "").trim()).digest("hex");
  if (hash !== record.hash) {
    return res.status(400).json({ success: false, message: "Invalid OTP code." });
  }
  otpStore.delete(String(target).trim());
  return res.json({ success: true, message: "OTP verified successfully." });
});

app.listen(PORT, () => {
  console.log(`Video Editor AI backend listening on port ${PORT}`);
});
