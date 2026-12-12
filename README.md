# Spiritwolf API

## Run locally

### Prerequisites

- Node.js and npm
- PostgreSQL database (local PostgreSQL or [Neon](https://neon.tech/))
- Gemini API key for AI-powered analysis
- SMTP credentials for email verification (optional for other API development)

### Environment setup

1. Navigate to the `backend` directory.
2. Copy `.env.example` to `.env`.
3. Configure the environment variables:

| Variable                                    | Description                             |
| ------------------------------------------- | --------------------------------------- |
| `DATABASE_URL`                              | PostgreSQL or Neon connection string    |
| `AI_API_KEY`                                | Gemini API key                          |
| `AI_BASE_URL`                               | Gemini OpenAI-compatible endpoint       |
| `AI_MODEL`                                  | Gemini model name                       |
| `AI_TIMEOUT_MS`                             | AI request timeout in milliseconds      |
| `FRONTEND_ORIGIN`                           | Frontend origin for CORS                |
| `SMTP_*`                                    | SMTP credentials for email verification |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth credentials                |

**Gemini configuration example:**

```env
AI_API_KEY=your_gemini_api_key
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
AI_MODEL=gemini-3.5-flash-lite
AI_TIMEOUT_MS=45000
```

You can use another compatible AI provider by changing `AI_BASE_URL`, `AI_MODEL`, and `AI_API_KEY`.

For Neon, use the connection string provided by your Neon project. Keep credentials private and never commit `.env`.

For SMTP, use port `465` with `SMTP_SECURE=true`, or port `587` with `SMTP_SECURE=false`.

### Install and initialize

From the `backend` directory:

```bash
npm install
npm run prisma:generate
npm run prisma:push
```

### Start the development server

```bash
npm run dev
```

The API listens on port `4000` by default. Configure `PORT` and `FRONTEND_ORIGIN` in `.env` if needed.

The Prisma schema is located at `backend/prisma/schema.prisma`.

### Run tests

```bash
npm test
```

The test suite includes API utility and AI-provider error-handling tests.

## Postman

Import [`Spiritwolf API.postman_collection.json`](./Spiritwolf%20API.postman_collection.json) into Postman. The collection's `baseUrl` defaults to `http://localhost:4000`; change it if the API runs elsewhere. First send **Register**, retrieve the emailed code, set the collection's `verificationCode` variable, then send **Verify email**. Only after successful verification does the account exist and password login become available. Verification includes a session token and sets the session cookie; the collection saves the token for protected endpoints. Password login also returns and saves a token. Use the same `testEmail` and `testPassword` variables for register and login. Change the email before registering again, since duplicate registration returns `409`.

The file-reading request uses `multipart/form-data` with a `file` field. Select a local file in Postman; the collection includes the field but cannot bundle a file path. Supported formats are `.txt`, `.csv`, `.md`, `.pdf`, and `.xlsx`.

Google sign-in is a browser-based redirect flow. Start it at `GET /api/auth/google` in a browser; the configured callback handles Google's redirect. Callback parameters are issued by Google and should not be fabricated for a normal sign-in.

## Endpoints

Unless stated otherwise, errors have the form `{"error":"message"}`. Protected endpoints accept either a session cookie named `spiritwolf_session` or `Authorization: Bearer <token>`. Email/password registration sends a verification code and does not create an account or session until the code is verified. Google sign-in continues to use Google's verified-email claim and does not require this OTP. The code expires after 5 minutes, allows up to 5 incorrect attempts, and can be resent once per minute. Successful email verification and password login return a session token and set the session cookie; sessions expire after 7 days. JSON request bodies use `Content-Type: application/json`.

### `GET /health`

No authentication or request body.

**200 response**

```json
{ "status": "ok" }
```

### `POST /api/auth/register`

Begin account creation. `name` must be 2–120 characters, `email` must be valid, and `password` must be 8–128 characters. This sends a 6-digit code to the email address; it does not create an account or session yet.

**Request**

```json
{
  "name": "Taylor Example",
  "email": "taylor@example.com",
  "password": "ChangeMe123!"
}
```

**202 response**

```json
{
  "message": "A verification code has been sent to your email address.",
  "email": "taylor@example.com"
}
```

Duplicate email returns `409`; SMTP must be configured to deliver the code.

### `POST /api/auth/verify-email`

Verify the code sent by registration. The code expires after 5 minutes. Up to 5 incorrect attempts are allowed; request a new code after reaching the limit.

**Request**

```json
{
  "email": "taylor@example.com",
  "code": "123456"
}
```

**201 response**

```json
{
  "user": {
    "id": "user-id",
    "name": "Taylor Example",
    "email": "taylor@example.com"
  },
  "token": "session-token"
}
```

The response also sets the `spiritwolf_session` cookie. Send the returned token on subsequent API requests as `Authorization: Bearer session-token`.

### `POST /api/auth/verification/resend`

Resend a code for a pending registration. A resend is allowed once per minute. No pending registration returns a generic `202` response.

**Request**

```json
{
  "email": "taylor@example.com"
}
```

**202 response**

```json
{
  "message": "A new verification code has been sent to your email address.",
  "email": "taylor@example.com"
}
```

### `POST /api/auth/login`

Create a session for an existing email/password account. The email/password account is created only after successful registration-code verification; login never creates an account. Attempting login before registration and verification returns `401`.

**Request**

```json
{
  "email": "taylor@example.com",
  "password": "ChangeMe123!"
}
```

**200 response**

```json
{
  "user": {
    "id": "user-id",
    "name": "Taylor Example",
    "email": "taylor@example.com"
  },
  "token": "session-token"
}
```

Sets the session cookie and returns a token usable as a Bearer token. Invalid credentials or an account that has not been created by completing registration return `401`.

### `POST /api/auth/logout`

Revoke the current session when present and clear its cookie. No request body.

**200 response**

```json
{ "message": "Logged out." }
```

### `GET /api/auth/me`

Return the signed-in account. Requires a session.

**200 response**

```json
{
  "user": {
    "id": "user-id",
    "name": "Taylor Example",
    "email": "taylor@example.com"
  }
}
```

### `GET /api/auth/google`

Start Google OAuth. No request body. With Google OAuth configured, redirects to Google's consent page; without it, redirects to the frontend login page with `authError=google_not_configured`.

### `GET /api/auth/google/callback`

Google OAuth callback, normally called by Google with `code` and `state` query parameters after the `/google` flow. No JSON body. On success, sets the session cookie and redirects to the frontend. Errors redirect to the frontend login page with an `authError` query parameter.

### `GET /api/onboarding`

Return the signed-in user's saved four-step business profile and whether onboarding is complete. Requires a session. The frontend can use this to check whether onboarding is complete; it does not need to call the backend between UI steps.

**200 response**

```json
{
  "onboarding": null,
  "completed": false,
  "completedAt": null
}
```

### `POST /api/onboarding`

Submit all onboarding fields together once the user finishes the onboarding UI. Requires a session. The frontend collects answers across its four screens; it makes one backend request at the end. Send a single flat object inside the `onboarding` property. The server validates every field before saving anything and persists the complete profile in one upsert. Sending the request again replaces the existing profile.

**Request**

```json
{
  "onboarding": {
    "businessName": "Spiritwolf Labs",
    "industry": "B2B Cloud Infrastructure & SaaS",
    "stage": "Growing",
    "description": "Workflow automation for software teams.",
    "targetCustomerProfile": "Mid-market CISOs and Security Directors",
    "customerTypes": ["B2B Mid-Market"],
    "geographicMarkets": ["North America"],
    "averageDealSize": "$45,000",
    "salesMotion": "Sales-Assisted",
    "competitors": ["Vanta", "Drata"],
    "pricingModel": "Subscription / SaaS",
    "competitiveMoats": ["Proprietary IP", "Switching Cost"],
    "pricingFriction": "Enterprise prospects request custom terms.",
    "quarterlyGoals": ["Increase Conversion / Win Rate", "Reduce Churn"],
    "biggestObstacle": "Unclear ICP Definition",
    "businessInquiry": "Where should we focus next?",
    "planningHorizon": "12+ Months"
  }
}
```

All four screens' fields are submitted together as flat properties of `onboarding`; do not send numbered step objects or make requests between screens.

Step 1 requires `businessName` (1–120 chars), `industry` (1–100 chars), and `stage` (`Idea`, `Early`, `Growing`, or `Established`). `description` is optional (up to 1,000 chars).

Step 2 requires `targetCustomerProfile` (1–250 chars), one or more `customerTypes` (`B2B Enterprise`, `B2B Mid-Market`, `B2C / Consumer`, `B2B2C`), and one or more `geographicMarkets` (`North America`, `Europe / UK`, `APAC`, `Global`). `averageDealSize` (up to 50 chars) and `salesMotion` (`Product-Led (PLG)`, `Sales-Assisted`, `Channel / Partner`) are optional.

Step 3 requires a `competitors` array of up to 20 names (each 1–100 chars; it may be empty) and `pricingModel` (`Subscription / SaaS`, `Usage-based`, `Per-Seat`, or `Fixed Tier`). `competitiveMoats` is optional and may contain `Proprietary IP`, `Switching Cost`, `Data Network Effects`, or `Speed to Deployment`. `pricingFriction` is optional (up to 250 chars).

Step 4 requires one or more `quarterlyGoals` (`Increase Conversion / Win Rate`, `Scale Enterprise Outbound`, `Reduce Churn`, `Refine Pricing Tier`), `biggestObstacle` (`Unclear ICP Definition`, `Resource Constraints`, `Long Sales Cycles`, `Product Differentiation`), and `planningHorizon` (`1-3 Months`, `6 Months`, `12+ Months`). `businessInquiry` is optional (up to 500 chars).

Invalid or missing fields return `400`; no partial onboarding data is saved.

**200 response**

```json
{
  "onboarding": {
    "businessName": "Spiritwolf Labs",
    "industry": "B2B Cloud Infrastructure & SaaS",
    "stage": "Growing",
    "description": "Workflow automation for software teams.",
    "targetCustomerProfile": "Mid-market CISOs and Security Directors",
    "customerTypes": ["B2B Mid-Market"],
    "geographicMarkets": ["North America"],
    "averageDealSize": "$45,000",
    "salesMotion": "Sales-Assisted",
    "competitors": ["Vanta", "Drata"],
    "pricingModel": "Subscription / SaaS",
    "competitiveMoats": ["Proprietary IP", "Switching Cost"],
    "pricingFriction": "Enterprise prospects request custom terms.",
    "quarterlyGoals": ["Increase Conversion / Win Rate", "Reduce Churn"],
    "biggestObstacle": "Unclear ICP Definition",
    "businessInquiry": "Where should we focus next?",
    "planningHorizon": "12+ Months"
  },
  "completed": true,
  "completedAt": "2026-01-01T12:00:00.000Z",
  "next": "analysis"
}
```

The frontend can navigate to the decision-analysis screen after this response. `POST /api/analysis` returns `409` until onboarding is complete; the flat onboarding profile is automatically included as analysis context.

### `POST /api/analysis`

Generate and save a decision report. Requires a session and a configured `AI_API_KEY`. `decision` is required (8–500 characters); other fields are optional. `details` is limited to 2,000 characters, `context` to 50,000 characters, and `externalResearch` must be a boolean.

**Request**

```json
{
  "decision": "Should we launch the new subscription plan?",
  "details": "We are considering a three-month pilot before a full launch.",
  "context": "Current retention is 84%; the plan is still being validated.",
  "externalResearch": false
}
```

**201 response**

```json
{
  "analysis": {
    "id": "analysis-id",
    "decision": "Should we launch the new subscription plan?",
    "report": {
      "executiveSummary": "A concise assessment of the decision.",
      "recommendation": "Run a limited pilot and review results before expanding.",
      "confidence": "medium",
      "keyConsiderations": ["Validate customer demand during the pilot."],
      "nextSteps": ["Define success metrics before the pilot begins."],
      "assumptions": [
        "The retention figure reflects the current customer base."
      ],
      "risks": ["Pilot results may not represent broader demand."]
    },
    "createdAt": "2026-01-01T12:00:00.000Z"
  }
}
```

The report is generated by the configured AI provider, so its text will vary. `externalResearch: true` requests external research, but this backend does not provide a browsing tool and the report should state that limitation.

### `GET /api/analysis/history`

Return the current account's latest 50 analyses. Requires a session; no request body.

**200 response**

```json
{
  "analyses": [
    {
      "id": "analysis-id",
      "decision": "Should we launch the new subscription plan?",
      "report": {
        "executiveSummary": "A concise assessment of the decision.",
        "recommendation": "Run a limited pilot before expanding.",
        "confidence": "medium",
        "keyConsiderations": ["Validate customer demand."],
        "nextSteps": ["Define pilot success metrics."],
        "assumptions": ["The supplied retention figure is accurate."],
        "risks": ["The pilot may not represent broader demand."]
      },
      "createdAt": "2026-01-01T12:00:00.000Z"
    }
  ]
}
```

An account with no saved reports receives `{"analyses":[]}`.

### `POST /api/files/read`

Extract text from one uploaded file. Requires a session. Send `multipart/form-data` with the file in the `file` field; maximum upload size is 10 MB and extracted text is limited to 50,000 characters.

**200 response**

```json
{
  "fileName": "notes.txt",
  "text": "The extracted file contents.",
  "characters": 28
}
```

### Common errors

- `400` invalid/missing fields, malformed JSON, missing upload, or incorrect/expired verification code.
- `401` no valid session for a protected endpoint.
- `409` email already registered.
- `429` verification code resend cooldown or too many incorrect code attempts.
- `502` SMTP delivery failure.
- `503` SMTP settings missing or invalid.
- `413` upload or extracted text exceeds its size limit.
- `415` unsupported file extension.
- `422` file could not be read or contains no readable text.
- `502`, `503`, or `504` analysis provider errors or timeout.
- `502` or `503` SMTP delivery/configuration errors during registration.
- `404` unknown route.

Run focused backend checks with `npm test`.
