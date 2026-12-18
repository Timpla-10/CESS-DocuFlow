const nodemailer = require('nodemailer');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const host = process.env.SMTP_HOST || 'smtp.gmail.com';
const port = Number(process.env.SMTP_PORT) || 587;
const secure = process.env.SMTP_SECURE === 'true' || port === 465;
const user = process.env.SMTP_USER || '';
const rawPass = process.env.SMTP_PASS || '';
const pass = rawPass.replace(/\s+/g, '');

const transporter = nodemailer.createTransport({
  host,
  port,
  secure,
  connectionTimeout: 10000,
  greetingTimeout: 10000,
  socketTimeout: 15000,
  auth: {
    user,
    pass,
  },
  tls: {
    rejectUnauthorized: false,
  },
});

function resolveDefaultFrom(envFrom, smtpUser) {
  const raw = String(envFrom || '').trim();
  if (raw) {
    if (!raw.includes('<') && raw.includes('@')) {
      return `"CESS DocuFlow" <${raw}>`;
    }
    return raw.replace(/office\s+of\s+the\s+docuflo(?:w|e|we)?/gi, 'CESS DocuFlow');
  }
  return smtpUser
    ? `"CESS DocuFlow" <${smtpUser}>`
    : '"CESS DocuFlow" <cessdocuflow@gmail.com>';
}

const defaultFrom = resolveDefaultFrom(process.env.SMTP_FROM, user);

const isConfigured = Boolean(user && pass);

module.exports = {
  transporter,
  defaultFrom,
  resolveDefaultFrom,
  isConfigured,
  host,
  port,
  user,
};

