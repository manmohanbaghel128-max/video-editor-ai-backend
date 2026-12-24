# Video Editor AI — Backend & Android Setup Guide

## 1. Running the Configurable Backend Server

```bash
cd backend
cp .env.example .env
# Fill in AI_PROVIDER_BASE_URL, AI_PROVIDER_API_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET
npm install
npm start
```

Deploy behind **HTTPS** (e.g., Cloud Run, Render, Railway, or Nginx TLS), then enter the HTTPS base URL inside the Android app under **Profile → Settings → AI Backend Server Configuration** and tap **Test /health**.

### Security Notes
- All AI provider API keys and Razorpay secret keys stay exclusively in `backend/.env`.
- Text to Video strictly enforces 3 **successful** free trials before requiring a **verified** ₹99/month Razorpay payment (`HMAC-SHA256` signature check on `/verify-payment`).
- **Photo to Video** and **AI Photo Editor** remain **FREE FOREVER** with zero subscription gating.
- No broad storage permissions are used in Android — all gallery selection uses the zero-permission Android Photo Picker (`PickVisualMedia` / `PickMultipleVisualMedia`).
