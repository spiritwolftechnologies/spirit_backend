const nodemailer = require("nodemailer");
const { AppError } = require("../utils/appError");

async function sendPasswordResetEmail(email, name, token) {
  const { SMTP_HOST: host, SMTP_FROM: from, SMTP_USER: user, SMTP_PASSWORD: pass } = process.env;
  const port = Number(process.env.SMTP_PORT || 587);
  const secureValue = process.env.SMTP_SECURE;
  if (!host || !from || !user || !pass || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError(503, "Password recovery is not configured. Set the SMTP environment variables.");
  }
  if (secureValue && !["true", "false"].includes(secureValue.toLowerCase())) {
    throw new AppError(503, "SMTP_SECURE must be either true or false.");
  }
  const origin = (process.env.FRONTEND_ORIGIN || "http://localhost:3000").split(",")[0].trim().replace(/\/$/, "");
  const link = `${origin}/reset?token=${encodeURIComponent(token)}`;
  const safeName = String(name || "there").replace(/[<>"'&]/g, "");
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: secureValue ? secureValue.toLowerCase() === "true" : port === 465,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
  });
  try {
    await transporter.sendMail({
      from,
      to: email,
      subject: "Reset your Spiritwolf password",
      text: `Hello ${safeName},\n\nUse this one-time link to reset your password. It expires in 15 minutes.\n\n${link}\n\nIf you did not request this, you can ignore this email.`,
      html: `<p>Hello ${safeName},</p><p>Use this one-time link to reset your password. It expires in 15 minutes.</p><p><a href="${link}">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`,
    });
  } catch (error) {
    console.error("Password reset email delivery failed:", error.message);
    throw new AppError(502, "Could not send the password reset email. Check SMTP settings and try again.");
  }
}

module.exports = { sendPasswordResetEmail };
