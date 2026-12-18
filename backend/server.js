const express = require('express');
const cors = require('cors');
const serverConfig = require('./config/server');
const swaggerSpec = require('./config/swagger');
const apiRoutes = require('./routes');
const { sanitizeForLog } = require('./services/authService');

const app = express();

const allowedOrigins = [
  'https://cess-docu-flow.vercel.app',
  'http://localhost:5173',
  'http://localhost:8080',
  ...(process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean)
    : []),
];

app.use(
  cors({
    origin(origin, callback) {
      if (
        !origin ||
        allowedOrigins.includes(origin) ||
        /^https:\/\/cess-docu-flow-[a-z0-9-]+\.vercel\.app$/i.test(origin)
      ) {
        return callback(null, true);
      }
      return callback(new Error(`CORS policy does not allow origin: ${origin}`));
    },
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-user-email',
      'x-user-id',
      'x-expected-user-id',
      'x-session-token',
    ],
  })
);
app.use(express.json({ limit: '15mb' }));

// Swagger API Documentation (Vercel-safe CDN UI shell + Raw OpenAPI JSON Spec)
const SWAGGER_CDN = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14';
const swaggerHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CESS DocuFlow API Docs</title>
  <link rel="stylesheet" href="${SWAGGER_CDN}/swagger-ui.css" />
  <style>
    html { box-sizing: border-box; overflow-y: scroll; }
    *, *:before, *:after { box-sizing: inherit; }
    body { margin: 0; background: #fafafa; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${SWAGGER_CDN}/swagger-ui-bundle.js" crossorigin></script>
  <script src="${SWAGGER_CDN}/swagger-ui-standalone-preset.js" crossorigin></script>
  <script>
    window.onload = function () {
      window.ui = SwaggerUIBundle({
        url: '/api-docs.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        persistAuthorization: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: 'StandaloneLayout',
      });
    };
  </script>
</body>
</html>`;

app.get(['/api-docs', '/api-docs/'], (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(swaggerHtml);
});
app.get('/api-docs.json', (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.json(swaggerSpec);
});

// Root status endpoint
app.get('/', (req, res) => {
  res.json({
    status: 'online',
    service: 'CESS-DocuFlow Backend Server',
    database: 'Supabase PostgreSQL Connected',
    documentation: '/api-docs',
    endpoints: {
      docs: '/api-docs',
      docsJson: '/api-docs.json',
      health: '/api/health',
      login: 'POST /api/auth/login',
      register: 'POST /api/auth/register',
      passwordPolicy: 'GET /api/auth/password-policy',
      roles: 'GET /api/auth/roles',
      forgotPassword: 'POST /api/auth/forgot-password',
      resetPassword: 'POST /api/auth/reset-password',
      changePassword: 'POST /api/auth/change-password',
      me: 'GET /api/auth/me',
      whitelist: 'GET /api/auth/whitelist',
      masterlist: 'GET /api/auth/masterlist',
      pending: 'GET /api/auth/pending',
      documents: 'GET /api/documents',
      overview: 'GET /api/documents/overview',
      overdue: 'GET /api/documents/overdue',
      documentTypes: 'GET /api/document-types',
      folders: 'GET /api/documents/folders',
      files: 'POST /api/files/upload',
      notices: 'GET /api/notices',
      routes: 'GET /api/workflow/routes',
      directory: 'GET /api/directory',
      notificationLogs: 'GET /api/notifications/logs',
      homepage: 'GET /api/homepage',
      followUpRules: 'GET /api/follow-up-rules',
      consultations: 'GET /api/consultations',
      serviceFeedback: 'GET /api/service-feedback',
    },
  });
});

// Mount API routes
app.use('/api', apiRoutes);

// Global error handler (PB-03: ensures passwords are never exposed in error payloads or logs)
app.use((err, req, res, next) => {
  const status = err.status || 500;
  const bodySecrets = [
    req.body?.password,
    req.body?.currentPassword,
    req.body?.newPassword,
    req.body?.confirmPassword,
  ].filter(Boolean);
  const safeMessage = sanitizeForLog(err.message || 'Internal Server Error', bodySecrets);
  const errorPayload = { error: safeMessage };
  if (err.code && typeof err.code === 'string' && !/^[0-9A-Z]{5}$/.test(err.code)) {
    errorPayload.code = err.code;
  }
  if (Array.isArray(err.requirements)) {
    errorPayload.requirements = err.requirements;
  }
  res.status(status).json(errorPayload);
});

if (require.main === module) {
  app.listen(serverConfig.port, () => {
    console.log(`🚀 CESS-DocuFlow Backend running on http://localhost:${serverConfig.port}`);
  });
}

module.exports = app;
