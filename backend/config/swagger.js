/**
 * config/swagger.js
 * CESS DocuFlow OpenAPI 3.0.0 Specification
 * Provides interactive API documentation and schemas for Frontend integration and testing.
 */

const swaggerSpec = {
  openapi: '3.0.0',
  info: {
    title: 'CESS DocuFlow REST API',
    version: '1.0.0',
    description: `
**Web-Based Document Management and Tracking System**
College of Education and Social Sciences (CESS) & Integrated Developmental School (MSUN-IDS)
Mindanao State University at Naawan

### How to use this documentation:
1. **Authenticate**: Click the **Authorize 🔓** button below and enter your JWT token (\`Bearer <token>\`) or log in via \`POST /api/auth/login\` to get a token.
2. **Test Endpoints**: Expand any endpoint below and click **Try it out** to execute real requests against the backend.
3. **Role Enforcement**:
   - **Student / Faculty**: Document submissions (\`POST /api/documents\`), tracking, resubmission.
   - **College Secretary**: Completeness checks (\`/check\`), workstation queues (\`/queues\`), document types configuration, route sequence administration.
   - **Reviewers (Chairperson, Dean, IDS Principal, OVCAA, Chancellor)**: Endorsements & approvals (\`/review\`), returns (\`/return\`), rejections (\`/reject\`).
    `,
    contact: {
      name: 'CESS DocuFlow Development Team',
      email: 'cess.docuflow@msunaawan.edu.ph',
    },
  },
  servers: [
    {
      url: '/',
      description: 'Current Server (Same Origin)',
    },
    {
      url: 'https://cess-docuflow-backend-git-backend-timpla-10.vercel.app',
      description: 'Vercel Backend Preview',
    },
    {
      url: 'http://localhost:5000',
      description: 'Local Development Server',
    },
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Provide a valid JWT token obtained from POST /api/auth/login or POST /api/auth/google',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: {
            type: 'string',
            example: 'Forbidden: Role \'Student\' is not permitted to perform \'check_requirements\'.',
          },
        },
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: {
            type: 'string',
            format: 'email',
            example: 'secretary@msunaawan.edu.ph',
          },
          password: {
            type: 'string',
            format: 'password',
            example: 'secretary123',
          },
          rememberMe: {
            type: 'boolean',
            example: true,
            description: 'PB-04: Optional Remember-me keeping active session for 7 days',
          },
        },
      },
      LoginResponse: {
        type: 'object',
        properties: {
          message: { type: 'string', example: 'Login successful.' },
          token: { type: 'string', example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
          user: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string', example: 'Ms. Carmela Ortiz' },
              email: { type: 'string', example: 'secretary@msunaawan.edu.ph' },
              role: { type: 'string', example: 'secretary' },
              roleLabel: { type: 'string', example: 'College Secretary' },
              origin: { type: 'string', example: 'CESS' },
              department: { type: 'string', example: 'Office of the College Secretary' },
            },
          },
        },
      },
      DocumentSubmissionRequest: {
        type: 'object',
        required: ['title', 'docTypeId'],
        properties: {
          title: { type: 'string', example: 'Application for Completion of INC in Ed 101' },
          description: { type: 'string', example: 'Completing incomplete grade under Prof. Cruz.' },
          docTypeId: { type: 'integer', example: 1, description: 'Document type ID (1: INC, 2: Add/Drop, 3: Graduation, 4: Leave, 5: Travel Order, 6: Clearance)' },
          origin: { type: 'string', enum: ['CESS', 'IDS'], example: 'CESS' },
          attachments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', example: 'INC_Completion_Form.pdf' },
                url: { type: 'string', example: '/uploads/sample_inc.pdf' },
                sizeKb: { type: 'number', example: 250 },
                type: { type: 'string', example: 'application/pdf' },
                formId: { type: 'string', example: 'req-1' },
              },
            },
          },
        },
      },
      CompletenessCheckRequest: {
        type: 'object',
        required: ['decision'],
        properties: {
          decision: {
            type: 'string',
            enum: ['complete', 'return', 'reject'],
            example: 'complete',
            description: '\'complete\' routes to next office; \'return\' returns to student for revision; \'reject\' closes request.',
          },
          remarks: { type: 'string', example: 'All required clearance forms and signatures verified.' },
          nextOfficeName: { type: 'string', example: 'Department Chairperson' },
          signatureMethod: {
            type: 'string',
            enum: ['wet', 'electronic'],
            example: 'electronic',
            description: 'Optional signature mode; when \'electronic\', records the Secretary\'s signature (auto-falling back to Account Settings signature_url if signatureImage is omitted).',
          },
          signatureImage: {
            type: 'string',
            description: 'Optional PNG/JPEG/WEBP data URL for inline College Secretary e-signature.',
          },
        },
      },
      ReviewDecisionRequest: {
        type: 'object',
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['endorse', 'approve', 'defer', 'return', 'reject'],
            example: 'endorse',
            description: '\'endorse\' passes to next office; \'approve\' provides approval; \'defer\' places on hold; \'return\' sends back with remarks; \'reject\' disapproves.',
          },
          remarks: { type: 'string', example: 'Recommending approval. Academic requirements satisfied.' },
          nextOfficeName: { type: 'string', example: 'College Dean' },
          signatureMethod: {
            type: 'string',
            enum: ['wet', 'electronic'],
            example: 'electronic',
            description: 'Optional signature mode; for Chairperson/Dean, \'electronic\' records their e-signature (auto-falling back to Account Settings signature_url).',
          },
          signatureImage: {
            type: 'string',
            description: 'Optional PNG/JPEG/WEBP data URL for inline official e-signature.',
          },
        },
      },
      SignaturePlacement: {
        type: 'object',
        description: 'Optional percentage placement coordinates for stamping an e-signature directly inside a PDF or image attachment.',
        properties: {
          attachmentId: { type: 'string', nullable: true, example: 'att-uuid' },
          page: { type: 'integer', minimum: 1, example: 1 },
          xPct: { type: 'number', minimum: 0, maximum: 95, example: 48.5 },
          yPct: { type: 'number', minimum: 0, maximum: 95, example: 76.2 },
          widthPct: { type: 'number', minimum: 10, maximum: 60, example: 24 },
        },
      },
      PreparedBySignatory: {
        type: 'object',
        nullable: true,
        description: 'Owning Faculty member\'s printed name and Account Settings e-signature for automatic "Prepared by" display.',
        properties: {
          name: { type: 'string', example: 'Hannah Lou S. Onganiza' },
          signatureUrl: { type: 'string', nullable: true, description: 'Data image URL (PNG/JPEG/WEBP) from Account Settings.' },
        },
      },
      DetectedSignatory: {
        type: 'object',
        description: 'Signatory slot detected inside the submitted document (strictly scoped to College Secretary, Department Chairperson, and College Dean).',
        properties: {
          role: { type: 'string', enum: ['secretary', 'chairperson', 'dean'] },
          officeLabel: { type: 'string', example: 'Department Chairperson' },
          matchedText: { type: 'string', example: 'Reviewed by: · Department Chairperson' },
          source: { type: 'string', enum: ['docx', 'route'] },
        },
      },
      OfficialSignatory: {
        type: 'object',
        description: 'Live approval-gated e-signature state for a CESS official signatory (Secretary, Dept. Chairperson, or College Dean).',
        properties: {
          role: { type: 'string', enum: ['secretary', 'chairperson', 'dean'] },
          officeLabel: { type: 'string', example: 'College Dean' },
          detected: { type: 'boolean', example: true },
          source: { type: 'string', enum: ['docx', 'route', 'signature'] },
          status: { type: 'string', enum: ['signed', 'pending'], example: 'signed' },
          signerId: { type: 'string', format: 'uuid', nullable: true },
          signerName: { type: 'string', example: 'Emmylou A. Emperador, PhD' },
          signatureUrl: { type: 'string', nullable: true, description: 'Safe inline data:image/* URL when signed.' },
          signedAt: { type: 'string', format: 'date-time', nullable: true },
          actionType: { type: 'string', nullable: true, example: 'Approved' },
          placement: { $ref: '#/components/schemas/SignaturePlacement', nullable: true },
        },
      },
      DocumentSignatoryResponse: {
        type: 'object',
        properties: {
          preparedBy: { $ref: '#/components/schemas/PreparedBySignatory' },
          detectedSignatories: {
            type: 'array',
            items: { $ref: '#/components/schemas/DetectedSignatory' },
          },
          officialSignatories: {
            type: 'array',
            items: { $ref: '#/components/schemas/OfficialSignatory' },
          },
        },
      },
      ReturnRequest: {
        type: 'object',
        required: ['reason'],
        properties: {
          reason: { type: 'string', example: 'Please attach the official assessment receipt from the Cashier.' },
          remarks: { type: 'string', example: 'Missing assessment receipt.' },
        },
      },
      RejectRequest: {
        type: 'object',
        required: ['reason'],
        properties: {
          reason: { type: 'string', example: 'Exceeded the maximum 1-year residency policy for INC completion.' },
        },
      },
      ResubmitRequest: {
        type: 'object',
        properties: {
          resubmission_remarks: { type: 'string', example: 'Uploaded the missing official receipt as requested.' },
          attachments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', example: 'Official_Receipt_Cashier.pdf' },
                url: { type: 'string', example: '/uploads/receipt_v2.pdf' },
                sizeKb: { type: 'number', example: 180 },
              },
            },
          },
        },
      },
      DocumentTypeCreateRequest: {
        type: 'object',
        required: ['name', 'origin'],
        properties: {
          name: { type: 'string', example: 'Certificate of Good Moral Character' },
          origin: { type: 'string', enum: ['CESS', 'IDS'], example: 'CESS' },
          audience: { type: 'string', enum: ['student', 'faculty', 'all'], example: 'student' },
          processingDays: { type: 'integer', example: 3 },
          description: { type: 'string', example: 'Official college moral character certificate issued by Dean Office.' },
          templateUrl: { type: 'string', example: '/templates/Good_Moral_Template.pdf' },
          requirements: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                form_name: { type: 'string', example: 'Barangay Clearance Copy' },
                is_required: { type: 'boolean', example: true },
                source_office: { type: 'string', example: 'Local Barangay Hall' },
              },
            },
          },
        },
      },
      DocumentFolderRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', example: 'Research Ethics Endorsement' },
          description: { type: 'string', example: 'Endorsement requests for CESS research ethics review.' },
          summary: { type: 'string', example: 'Endorsement requests for CESS research ethics review.' },
          category: {
            type: 'string',
            enum: ['academic', 'administrative', 'accreditation', 'financial', 'general'],
            example: 'academic',
          },
          purpose: { type: 'string', example: 'Track faculty and student ethics endorsement filings.' },
          origin: { type: 'string', enum: ['CESS', 'IDS'], example: 'CESS' },
          audience: {
            type: 'string',
            enum: ['student', 'faculty', 'all', 'both'],
            example: 'all',
            description: "Target requester audience ('both' is normalized to 'all'; defaults to 'all' for folders).",
          },
          standard_processing_days: { type: 'integer', example: 3 },
          template_url: { type: 'string', example: '/templates/Ethics_Endorsement_Form.pdf' },
          requirements: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                form_name: { type: 'string', example: 'Ethics Review Form' },
                is_required: { type: 'boolean', example: true },
                source_office: { type: 'string', example: 'College Secretary' },
                template_url: { type: 'string', nullable: true, example: null },
              },
            },
          },
        },
      },
      WorkflowRouteUpdateRequest: {
        type: 'object',
        required: ['sequence'],
        properties: {
          sequence: {
            type: 'array',
            items: { type: 'string' },
            example: ['College Secretary', 'Department Chairperson', 'College Dean', 'College Secretary'],
            description: 'Ordered office sequence. Must start and end with College Secretary.',
          },
          reason: { type: 'string', example: 'Institutional procedural update approved by College Council.' },
        },
      },
      NotificationAuditLogEntry: {
        type: 'object',
        properties: {
          notification_id: { type: 'string', format: 'uuid' },
          event: { type: 'string', example: 'Document Returned Notice' },
          category: { type: 'string', enum: ['workflow', 'system_email'] },
          notification_type: {
            type: 'string',
            enum: ['Status_Update', 'Reminder_3_Days', 'Return_Alert', 'Reject_Alert', 'Release_Alert', 'Notice_Minutes_Alert'],
          },
          delivery_method: { type: 'string', enum: ['Email', 'In_System', 'Both'] },
          result: { type: 'string', enum: ['Pending', 'Sent', 'Failed'] },
          timestamp: { type: 'string', format: 'date-time' },
          safeError: { type: 'string', nullable: true, example: 'SMTP server rejected recipient address.' },
          retryable: { type: 'boolean' },
          retryCount: { type: 'integer' },
          recipientSummary: {
            type: 'object',
            properties: {
              userId: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
              email: { type: 'string' },
              department: { type: 'string' },
            },
          },
        },
      },
      OfficialTemplateUpdateRequest: {
        type: 'object',
        required: ['fileName'],
        properties: {
          fileName: { type: 'string', example: 'CESS_Official_Course_Syllabus_Template_v2.docx' },
          fileUrl: { type: 'string', example: '/templates/CESS_Official_Course_Syllabus_Template_v2.docx' },
          fileSize: { type: 'string', example: '158 KB' },
          description: { type: 'string', example: 'Updated OBE syllabus template with revised assessment rubrics.' },
          academicTerm: { type: 'string', example: '2026-2027 (2nd Semester)' },
          effectiveDate: { type: 'string', format: 'date', example: '2026-11-15' },
          changeNotes: { type: 'string', example: 'Added CHED OBE alignment section.' },
          announcementTitle: { type: 'string', example: 'Official Syllabus Template Updated to v2' },
          announcementContent: { type: 'string', example: 'All faculty are advised to download the new OBE template.' },
          targetAudience: { type: 'string', enum: ['Faculty', 'All', 'Student'], example: 'Faculty' },
        },
      },
      FacultyListingUpsertRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          userId: { type: 'string', format: 'uuid', nullable: true },
          name: { type: 'string', example: 'Dr. Elena Magno' },
          email: { type: 'string', example: 'elena.magno@msunaawan.edu.ph' },
          department: { type: 'string', example: 'Department of Secondary and Elementary Education' },
          unit: { type: 'string', enum: ['CESS', 'IDS'], example: 'CESS' },
          position: { type: 'string', example: 'Associate Professor III' },
          biography: { type: 'string', example: 'Specializes in Curriculum Development and Assessment.' },
          consultationHours: { type: 'string', example: 'Tue/Thu 10:00 AM - 12:00 PM' },
        },
      },
      SubjectListingCreateRequest: {
        type: 'object',
        required: ['subjectCode', 'subjectName'],
        properties: {
          subjectCode: { type: 'string', example: 'EDUC 115' },
          subjectName: { type: 'string', example: 'Curriculum Innovation and Pedagogy' },
          description: { type: 'string', example: 'Core teacher education course.' },
          department: { type: 'string', example: 'Department of Secondary and Elementary Education' },
          unit: { type: 'string', enum: ['CESS', 'IDS'], example: 'CESS' },
          assignedFacultyId: { type: 'string', nullable: true },
        },
      },
      SyllabusUpdateRequest: {
        type: 'object',
        properties: {
          fileName: { type: 'string', example: 'EDUC101_Syllabus_Revised.pdf' },
          fileUrl: { type: 'string', example: '/syllabi/EDUC101_Syllabus_Revised.pdf' },
          academicYear: { type: 'string', example: '2026-2027' },
          semester: { type: 'string', example: '2nd Semester' },
          changeNotes: { type: 'string', example: 'Aligned with updated syllabus template.' },
        },
      },
      HomepageInfoUpdateRequest: {
        type: 'object',
        properties: {
          collegeName: { type: 'string', example: 'College of Education and Social Sciences (CESS)' },
          universityName: { type: 'string', example: 'Mindanao State University at Naawan' },
          tagline: { type: 'string', example: 'Excellence in Education and Social Inquiry' },
          heroTitle: { type: 'string', example: 'CESS DocuFlow — Institutional Document Portal' },
          heroSubtitle: { type: 'string' },
          heroBannerUrl: { type: 'string', example: '/assets/banners/cess-campus-hero.jpg' },
          about: { type: 'string' },
          mission: { type: 'string' },
          vision: { type: 'string' },
          coreValues: { type: 'array', items: { type: 'string' } },
          programsOffered: { type: 'array', items: { type: 'string' } },
          officeInfo: {
            type: 'object',
            properties: {
              officeName: { type: 'string' },
              location: { type: 'string' },
              publicEmail: { type: 'string' },
              contactNumber: { type: 'string' },
              officeHours: { type: 'string' },
            },
          },
          publish: { type: 'boolean', default: true, description: 'If false, stages changes as draft without altering live approved homepage.' },
          reason: { type: 'string', example: 'Updated AY 2026-2027 office hours and mission copy.' },
        },
      },
      HomepageLogosUpdateRequest: {
        type: 'object',
        properties: {
          universityLogo: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string', example: 'MSU at Naawan Official Seal' },
              url: { type: 'string', example: '/assets/logos/msu-naawan-seal-v2.png' },
              altText: { type: 'string' },
              isApproved: { type: 'boolean', default: true },
              isActive: { type: 'boolean', default: true },
            },
          },
          collegeLogo: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string', example: 'CESS Official College Emblem' },
              url: { type: 'string', example: '/assets/logos/cess-emblem-v2.png' },
              altText: { type: 'string' },
              isApproved: { type: 'boolean', default: true },
              isActive: { type: 'boolean', default: true },
            },
          },
          additionalLogos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                url: { type: 'string' },
                altText: { type: 'string' },
                isApproved: { type: 'boolean' },
                isActive: { type: 'boolean' },
              },
            },
          },
          publish: { type: 'boolean', default: true },
          reason: { type: 'string' },
        },
      },
      FollowUpRuleUpdateRequest: {
        type: 'object',
        properties: {
          name: { type: 'string', example: 'Standard 3-Day Pending Document Reminder' },
          enabled: { type: 'boolean', example: true },
          reminderIntervalDays: { type: 'number', minimum: 1, maximum: 30, example: 3 },
          cooldownHours: { type: 'number', minimum: 1, maximum: 720, example: 72 },
          maxRemindersPerStage: { type: 'integer', minimum: 1, maximum: 20, example: 3 },
          eligibleStatuses: {
            type: 'array',
            items: { type: 'string', enum: ['Submitted', 'Under_Review', 'With_External_Office', 'Returned_for_Revision'] },
            example: ['Submitted', 'Under_Review', 'With_External_Office'],
          },
          eligibleOrigins: {
            type: 'array',
            items: { type: 'string', enum: ['CESS', 'IDS'] },
            example: ['CESS', 'IDS'],
          },
          includeExpeditedOnly: { type: 'boolean', example: false },
          notifyHoldingOffice: { type: 'boolean', example: true },
          notifyRequester: { type: 'boolean', example: false },
          notifySecretaryOnOverdue: { type: 'boolean', example: true },
          escalationDays: { type: 'number', minimum: 1, maximum: 60, example: 5 },
          reason: { type: 'string', example: 'Adjusted reminder interval and cooldown policy per College Council.' },
        },
      },
      FollowUpRunRequest: {
        type: 'object',
        properties: {
          dryRun: { type: 'boolean', default: false },
          documentIds: { type: 'array', items: { type: 'string', format: 'uuid' } },
          asOf: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  tags: [
    { name: 'Auth', description: 'Authentication, Google SSO & Registration' },
    { name: 'Documents', description: 'Document request lifecycle, listing, details & timeline' },
    { name: 'Secretary Workstation', description: 'Completeness checking, queues, user whitelist & approvals' },
    { name: 'Reviewer Decisions', description: 'Office endorsement, final approval, returning & rejection' },
    { name: 'Document Types', description: 'Administrative document types, requirements checklist & templates (PB-44)' },
    { name: 'Workflow Routes', description: 'Office sequence configuration, CESS vs IDS routing & audit logs (PB-45)' },
    { name: 'Notifications', description: 'In-system alerts, user preferences & Secretary email audit log (PB-05, PB-06, PB-42)' },
    { name: 'Faculty & Syllabus Directory', description: 'Directory browsing, Secretary-managed templates, announcements & listings (PB-38, PB-40)' },
    { name: 'Homepage & College Info', description: 'Public approved college homepage, logos & Secretary maintenance (PB-47)' },
    { name: 'Automated Follow-Up Rules', description: 'Configurable pending reminder rules, duplicate guard & dispatch engine (PB-46)' },
    { name: 'User & Role Management', description: 'User account inspection, role assignment, whitelist & audit logs (PB-43)' },
  ],
  paths: {
    '/api/health': {
      get: {
        summary: 'System health check',
        tags: ['Auth'],
        responses: {
          200: {
            description: 'Server status and service check',
          },
        },
      },
    },

    // --- AUTHENTICATION ---
    '/api/auth/login': {
      post: {
        summary: 'Log in with university email and password',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } } },
        },
        responses: {
          200: { description: 'Authenticated successfully', content: { 'application/json': { schema: { $ref: '#/components/schemas/LoginResponse' } } } },
          401: { description: 'Invalid credentials', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
        },
      },
    },
    '/api/auth/google': {
      post: {
        summary: 'Log in via Google OAuth (@msunaawan.edu.ph domain enforced)',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: {
                  email: { type: 'string', format: 'email', example: 'student@msunaawan.edu.ph' },
                  name: { type: 'string', example: 'Maria Santos' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Google login successful', content: { 'application/json': { schema: { $ref: '#/components/schemas/LoginResponse' } } } },
          403: { description: 'Non-MSUN email rejected' },
        },
      },
    },
    '/api/auth/password-policy': {
      get: {
        summary: 'Retrieve public password limitation rules (8-64 chars, upper, lower, number; special optional)',
        tags: ['Auth'],
        responses: {
          200: { description: 'Active password limitation policy and requirements list' },
        },
      },
    },
    '/api/auth/roles': {
      get: {
        summary: 'Get canonical institutional roles and allowed Unit/School (origin) options for registration',
        description: 'Public metadata endpoint returning all supported roles (including ids_principal / IDS Principal) and their valid units (e.g., College Dean -> CESS only; IDS Principal -> IDS only; Faculty & Student -> CESS or IDS).',
        tags: ['Auth'],
        responses: {
          200: {
            description: 'Role catalog with allowedOrigins, defaultOrigin, aliases, and unit labels',
          },
        },
      },
    },
    '/api/auth/register': {
      post: {
        summary: 'Register a new account with automatic Masterlist scanning and password validation',
        description: 'Enforces institutional @msunaawan.edu.ph email, password policy, role alias normalization (e.g., principal -> ids_principal), and Role <-> Unit/School constraints (College Dean is CESS-only; IDS Principal is IDS-only).',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  name: { type: 'string', example: 'Juan Dela Cruz' },
                  firstName: { type: 'string', example: 'Juan' },
                  lastName: { type: 'string', example: 'Dela Cruz' },
                  email: { type: 'string', format: 'email', example: 'newstudent@msunaawan.edu.ph' },
                  password: { type: 'string', example: 'StudentPass2026' },
                  confirmPassword: { type: 'string', example: 'StudentPass2026' },
                  idNumber: { type: 'string', example: '2026-0123' },
                  requestedRole: {
                    type: 'string',
                    enum: ['student', 'faculty', 'ids_principal', 'principal', 'chairperson', 'dean', 'secretary', 'ovcaa', 'vcaf', 'ovcsas', 'chancellor'],
                    example: 'ids_principal',
                    description: 'Canonical role or alias (e.g., principal -> ids_principal).',
                  },
                  department: { type: 'string', example: 'Integrated Developmental School' },
                  origin: {
                    type: 'string',
                    enum: ['CESS', 'IDS'],
                    example: 'IDS',
                    description: 'Must match allowed Unit/School for the selected role (College Dean: CESS only; IDS Principal: IDS only).',
                  },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Matched on official masterlist — automatically verified and activated' },
          202: { description: 'Not found on masterlist — queued for College Secretary verification (retaining requestedRole & requestedOrigin)' },
          400: { description: 'Validation error (invalid email, password policy violation, unsupported role, invalid role-unit pair INVALID_ROLE_ORIGIN, or masterlist ID mismatch)' },
          409: { description: 'Conflict: email already registered or ID number linked to another email on masterlist' },
        },
      },
    },
    '/api/auth/masterlist': {
      get: {
        summary: 'List official masterlist & whitelisted accounts with registration status (Secretary only)',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'role', in: 'query', schema: { type: 'string' } },
          { name: 'origin', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS'] } },
          { name: 'registrationStatus', in: 'query', schema: { type: 'string', enum: ['Registered', 'Unclaimed'] } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Masterlist entries' },
          403: { description: 'Forbidden: College Secretary only' },
        },
      },
      post: {
        summary: 'Add a single institutional masterlist entry (Secretary only - Alias: /api/auth/whitelist)',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: {
          201: { description: 'Masterlist entry added' },
          409: { description: 'Duplicate entry prevented' },
        },
      },
    },
    '/api/auth/masterlist/import': {
      post: {
        summary: 'Bulk import masterlist entries and auto-verify any matching pending registrations (Secretary only)',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: {
          201: { description: 'Masterlist imported with created/updated/autoVerifiedPending/duplicate stats' },
          403: { description: 'Forbidden: College Secretary only' },
        },
      },
    },
    '/api/auth/masterlist/scan': {
      post: {
        summary: 'Scan official masterlist by email and/or ID number (Secretary only)',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Masterlist scan result (matched / id_mismatch / email_id_conflict / not_found)' },
          403: { description: 'Forbidden: College Secretary only' },
        },
      },
    },
    '/api/auth/logout': {
      post: {
        summary: 'Log out and invalidate the active session (PB-04)',
        tags: ['Auth'],
        security: [{ BearerAuth: [] }],
        responses: {
          200: {
            description: 'Session terminated and logged out successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    message: { type: 'string', example: 'Logged out successfully. Session terminated.' },
                  },
                },
              },
            },
          },
          401: { description: 'Missing or invalid session credentials' },
        },
      },
    },
    '/api/auth/me': {
      get: {
        summary: 'Get currently authenticated user session and role profile',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'User profile retrieved' },
          401: { description: 'Unauthorized' },
        },
      },
    },

    // --- DOCUMENTS (CORE LIFECYCLE) ---
    '/api/documents': {
      get: {
        summary: 'List documents (Role-filtered: Requester sees own, Reviewer sees routed, Secretary sees all)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string' }, description: 'Filter by status (Submitted, Under_Review, Returned, Rejected, Released)' },
          { name: 'origin', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS'] } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'queue', in: 'query', schema: { type: 'string' }, description: 'PB-20: Filter by workstation queue' },
          { name: 'stage', in: 'query', schema: { type: 'string' }, description: 'PB-28: Filter by lifecycle stage (awaiting_verification, in_review, ready_for_release, returned, rejected, released)' },
          { name: 'office', in: 'query', schema: { type: 'string' }, description: 'PB-28: Filter by current holding office name (e.g. chairperson, dean, secretary)' },
          { name: 'officeId', in: 'query', schema: { type: 'integer' }, description: 'PB-28: Filter by current holding office ID' },
          { name: 'overdue', in: 'query', schema: { type: 'boolean' }, description: 'PB-28: Filter documents exceeding standard turnaround time' },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['oldest', 'newest', 'waiting_longest'], default: 'oldest' }, description: 'PB-29: Queue ordering (default oldest eligible first / FIFO per SRS 3.9)' },
          { name: 'priority', in: 'query', schema: { type: 'string', enum: ['Urgent', 'Standard'] }, description: 'PB-29: Filter by priority' },
          { name: 'is_expedited', in: 'query', schema: { type: 'boolean' }, description: 'PB-29: Filter approved expedited exception requests only' },
          { name: 'view', in: 'query', schema: { type: 'string', enum: ['active', 'archived', 'all'] }, description: 'PB-35: Filter by active vs archived lifecycle view' },
          { name: 'archived', in: 'query', schema: { type: 'boolean' }, description: 'PB-35: Boolean shorthand for archived (true) vs active (false) records' },
          { name: 'docTypeId', in: 'query', schema: { type: 'integer' }, description: 'PB-35: Filter by document type ID' },
          { name: 'category', in: 'query', schema: { type: 'string' }, description: 'PB-35: Filter by document type / category name' },
          { name: 'groupBy', in: 'query', schema: { type: 'string', enum: ['type', 'category', 'origin', 'audience', 'status'] }, description: 'PB-35: Group records into repository groups' },
          { name: 'dateFrom', in: 'query', schema: { type: 'string', format: 'date' }, description: 'PB-35: Filter records submitted on or after this date' },
          { name: 'dateTo', in: 'query', schema: { type: 'string', format: 'date' }, description: 'PB-35: Filter records submitted on or before this date' },
        ],
        responses: {
          200: { description: 'List of accessible document requests' },
          401: { description: 'Unauthorized' },
        },
      },
      post: {
        summary: 'Submit a new document request (Students, CESS Faculty, IDS Faculty)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentSubmissionRequest' } } },
        },
        responses: {
          201: { description: 'Document request submitted successfully' },
          400: { description: 'Missing required fields' },
          403: { description: 'Role not permitted to submit document or type mismatch' },
        },
      },
    },
    '/api/documents/{id}': {
      get: {
        summary: 'Get single document details, current office, waiting time, and permitted actions',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Document UUID' }],
        responses: {
          200: { description: 'Document details with normalized timeline and office' },
          403: { description: 'Forbidden: Requester cannot view other users documents' },
          404: { description: 'Document not found' },
        },
      },
      put: {
        summary: 'Edit a returned document (PB-18: editing blocked while in routing, permitted only if Returned)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  description: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Document updated' },
          403: { description: 'Forbidden: Document cannot be edited while in routing' },
        },
      },
      delete: {
        summary: 'Soft-delete / archive guard (PB-48 AC 3: document records and audit history are never hard-deleted)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          403: { description: 'Forbidden: Hard-deletion of official document records is disabled; archive instead' },
        },
      },
    },
    '/api/documents/{id}/actions': {
      get: {
        summary: 'Get permitted actions for the calling user on this document at this stage (PB-24)',
        tags: ['Reviewer Decisions'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Permitted action options (e.g., endorse, approve, return, reject)' },
        },
      },
    },
    '/api/documents/{id}/history': {
      get: {
        summary: 'Get chronological audit timeline milestones and handoff history (PB-26, PB-48)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Chronological timeline history (immutable, verified)' },
        },
      },
    },
    '/api/documents/{id}/route': {
      get: {
        summary: 'Get configured workflow route, step progression, and document snapshot sequence (PB-25, PB-45)',
        tags: ['Workflow Routes'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Route progression and active snapshot sequence' },
        },
      },
    },
    '/api/documents/{id}/attachments': {
      get: {
        summary: 'Get versioned document attachments (PB-49 access protected)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'List of attachments for this document' },
          403: { description: 'Forbidden: Caller not authorized to view attachments' },
        },
      },
      post: {
        summary: 'Attach a file to an existing document (multipart/form-data, base64 JSON, or storagePath; max 20 MB)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          201: { description: 'Attachment uploaded and linked to document revision' },
          400: { description: 'Invalid file format or size limit exceeded' },
          403: { description: 'Forbidden: Only document owner or College Secretary may attach files' },
        },
      },
    },
    '/api/documents/{id}/attachments/{attachmentId}': {
      get: {
        summary: 'Get metadata and download/preview URLs for a single document attachment',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Attachment metadata and authorized URLs' },
          403: { description: 'Forbidden' },
          404: { description: 'Attachment not found' },
        },
      },
    },
    '/api/documents/{id}/attachments/{attachmentId}/download': {
      get: {
        summary: 'Download document attachment (permanently embeds Faculty + signed Sec./Dept. Chair./Dean e-signatures into .docx downloads)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'stream', in: 'query', schema: { type: 'boolean' }, description: 'Set stream=true to stream binary bytes directly with Content-Disposition: attachment.' },
        ],
        responses: {
          200: { description: 'Signed binary attachment stream (when stream=true) or signed download metadata JSON' },
          403: { description: 'Forbidden' },
          404: { description: 'Attachment not found' },
        },
      },
    },

    // --- SECRETARY WORKSTATION & GATES ---
    '/api/documents/{id}/check': {
      post: {
        summary: 'Perform completeness check and initial routing (College Secretary only - PB-20, PB-22)',
        tags: ['Secretary Workstation'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CompletenessCheckRequest' } } },
        },
        responses: {
          200: { description: 'Completeness check recorded; document routed to first reviewing office' },
          403: { description: 'Forbidden: Only College Secretary can perform completeness check' },
        },
      },
    },
    '/api/documents/{id}/flag-exception': {
      post: {
        summary: 'Flag approved exception for expedited queue priority (PB-29, SRS 3.9)',
        tags: ['Reviewer Decisions'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: {
                  reason: { type: 'string', example: 'Graduation clearance deadline: Registrar requires immediate endorsement.' },
                  priority: { type: 'string', enum: ['Urgent', 'Standard'], default: 'Urgent' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Approved exception flagged and prioritized in FIFO queue' },
          400: { description: 'Missing required reason' },
          403: { description: 'Forbidden: Requires Secretary or Reviewer role' },
          404: { description: 'Document not found' },
        },
      },
    },
    '/api/documents/workflow-map': {
      get: {
        summary: 'Get Secretary visual workflow map, live office counts, and bottleneck analysis (PB-28, SRS 3.11)',
        tags: ['Secretary Workstation'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Institutional workflow map with zero double-counting office & stage counts, overdue metrics, and active route topologies' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Requires Secretary or Reviewer role' },
        },
      },
    },
    '/api/documents/queues': {
      get: {
        summary: 'Get Secretary workstation 6-queue categorization and exact counts (PB-20)',
        tags: ['Secretary Workstation'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Queues: intake, routed, returned, external, release, archived with counts' },
          403: { description: 'Forbidden: Secretary access only' },
        },
      },
    },
    '/api/documents/repository': {
      get: {
        summary: 'Browse Central Repository grouped by type/category with distinct Active and Archived views (PB-35)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'view', in: 'query', schema: { type: 'string', enum: ['active', 'archived', 'all'], default: 'active' }, description: 'PB-35: Distinct active vs archived lifecycle view' },
          { name: 'groupBy', in: 'query', schema: { type: 'string', enum: ['type', 'category', 'origin', 'audience', 'status'], default: 'type' }, description: 'PB-35: Repository grouping dimension' },
          { name: 'docTypeId', in: 'query', schema: { type: 'integer' }, description: 'Filter by document type ID' },
          { name: 'category', in: 'query', schema: { type: 'string' }, description: 'Filter by document type/category name' },
          { name: 'origin', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS'] } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'dateFrom', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'dateTo', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'includeEmpty', in: 'query', schema: { type: 'boolean', default: false }, description: 'Include empty eligible document type folders' },
        ],
        responses: {
          200: { description: 'Grouped central repository records, category counts, and summary' },
          400: { description: 'Invalid view or groupBy parameter' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/documents/archive': {
      get: {
        summary: 'Browse distinct Archived Records vault (Released, Rejected, Archived) grouped by type/category (PB-35)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'groupBy', in: 'query', schema: { type: 'string', enum: ['type', 'category', 'origin', 'audience', 'status'], default: 'type' } },
          { name: 'docTypeId', in: 'query', schema: { type: 'integer' } },
          { name: 'category', in: 'query', schema: { type: 'string' } },
          { name: 'origin', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS'] } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'includeEmpty', in: 'query', schema: { type: 'boolean', default: false } },
        ],
        responses: {
          200: { description: 'Grouped archived records vault strictly separated from active records' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/documents/{id}/archive': {
      post: {
        summary: 'Archive a document record into the central archive vault (PB-35 - CESS Secretary only)',
        tags: ['Secretary Workstation'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  remarks: { type: 'string', example: 'Archived after completion.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Document archived and moved strictly to Archived view' },
          400: { description: 'Document is already archived' },
          403: { description: 'Forbidden: Only CESS Secretary may archive documents' },
          404: { description: 'Document not found' },
        },
      },
    },

    // --- REVIEWER DECISIONS ---
    '/api/documents/{id}/review': {
      post: {
        summary: 'Record office decision (Endorse, Final Approve, Return, or Reject - PB-24, PB-25)',
        tags: ['Reviewer Decisions'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ReviewDecisionRequest' } } },
        },
        responses: {
          200: { description: 'Decision recorded and document routed to next office' },
          400: { description: 'Invalid transition or bypass attempt (e.g. skipping IDS Principal)' },
          403: { description: 'Forbidden: Out-of-turn action or unauthorized role' },
        },
      },
    },
    '/api/documents/{id}/return': {
      post: {
        summary: 'Return document for student/faculty revision with mandatory reason (PB-22)',
        tags: ['Reviewer Decisions'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ReturnRequest' } } },
        },
        responses: {
          200: { description: 'Document returned; notification dispatched' },
          400: { description: 'Missing required return reason' },
        },
      },
    },
    '/api/documents/{id}/reject': {
      post: {
        summary: 'Disapprove / reject document request with mandatory reason (PB-23)',
        tags: ['Reviewer Decisions'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/RejectRequest' } } },
        },
        responses: {
          200: { description: 'Document marked Rejected; normal routing halted' },
          400: { description: 'Missing required rejection reason' },
        },
      },
    },
    '/api/documents/{id}/resubmit': {
      post: {
        summary: 'Resubmit returned document with Revision 2 and corrected files (PB-19)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ResubmitRequest' } } },
        },
        responses: {
          200: { description: 'Document resubmitted under Revision 2 and routed back to Secretary queue' },
          400: { description: 'Document is not in Returned state' },
        },
      },
    },

    // --- DOCUMENT TYPES & TEMPLATES (PB-44) ---
    '/api/document-types': {
      get: {
        summary: 'List available document types and checklists (Filtered by user role & origin - PB-10, PB-44)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Array of active document types' },
        },
      },
      post: {
        summary: 'Create a new document type with checklists & SLA days (Admin/Secretary - PB-44)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentTypeCreateRequest' } } },
        },
        responses: {
          201: { description: 'Document type created' },
          403: { description: 'Forbidden: Only College Secretary can manage document types' },
        },
      },
    },
    '/api/document-types/{id}': {
      get: {
        summary: 'Get document type details, requirements, and turnaround days',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Document type details' },
        },
      },
      put: {
        summary: 'Update document type metadata, SLA days, or audience (Admin/Secretary - PB-44)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  processingDays: { type: 'integer' },
                  description: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Document type updated' },
        },
      },
      delete: {
        summary: 'Soft-deactivate document type (Hides from dropdowns, preserves existing requests - PB-44)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Document type deactivated (is_active: false)' },
        },
      },
    },
    '/api/document-types/{id}/template': {
      get: {
        summary: 'Get downloadable official blank form template URL (PB-44)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Template URL info' },
        },
      },
      put: {
        summary: 'Replace official blank form template (Admin/Secretary - PB-44)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['templateUrl'],
                properties: {
                  templateUrl: { type: 'string', example: '/templates/INC_Form_Template_v2.pdf' },
                  fileName: { type: 'string', example: 'INC_Form_Template_v2.pdf' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Template replaced successfully' },
        },
      },
    },

    // --- DOCUMENT FOLDERS SYNCHRONIZED WITH DOCUMENT TYPES (PB WANMILYON) ---
    '/api/documents/folders': {
      get: {
        summary: 'List document folders synchronized with the document_type catalog (Alias: /api/folders)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'origin', in: 'query', required: false, schema: { type: 'string', enum: ['CESS', 'IDS'] } },
          { name: 'audience', in: 'query', required: false, schema: { type: 'string', enum: ['student', 'faculty', 'all'] } },
          { name: 'category', in: 'query', required: false, schema: { type: 'string' } },
          { name: 'includeInactive', in: 'query', required: false, schema: { type: 'boolean' } },
        ],
        responses: {
          200: { description: 'Array of document folders synced with selectable Document Types' },
        },
      },
      post: {
        summary: 'Create a folder and immediately expose it in requester Document Type choices (Secretary only - Alias: /api/folders)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentFolderRequest' } } },
        },
        responses: {
          201: { description: 'Folder created and added to GET /api/document-types choices' },
          400: { description: 'Validation error (missing name, invalid origin/audience/processing days)' },
          403: { description: 'Forbidden: Only College Secretary can create folders' },
          409: { description: 'Conflict: Active folder/document type with the same name already exists for this origin' },
        },
      },
    },
    '/api/documents/folders/{id}': {
      get: {
        summary: 'Retrieve a single document folder and its synced Document Type record (Alias: /api/folders/{id})',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Folder and documentType details' },
          404: { description: 'Folder not found' },
        },
      },
      put: {
        summary: 'Update or rename a folder and sync Document Type choices (Secretary only - Alias: /api/folders/{id})',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentFolderRequest' } } },
        },
        responses: {
          200: { description: 'Folder and Document Type updated' },
          400: { description: 'Validation error' },
          403: { description: 'Forbidden: Only College Secretary can update folders' },
          404: { description: 'Folder not found' },
          409: { description: 'Conflict: Duplicate active folder/document type name' },
        },
      },
      delete: {
        summary: 'Soft-deactivate a folder, removing it from requester Document Type choices while preserving existing requests (Secretary only - Alias: /api/folders/{id})',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Folder deactivated (is_active: false)' },
          403: { description: 'Forbidden: Only College Secretary can deactivate folders' },
          404: { description: 'Folder not found' },
        },
      },
    },

    // --- WORKFLOW ROUTES CONFIGURATION (PB-45) ---
    '/api/workflow/routes': {
      get: {
        summary: 'Get approved workflow route sequences for CESS and IDS (PB-45)',
        tags: ['Workflow Routes'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Active route sequences and version numbers' },
        },
      },
    },
    '/api/workflow/routes/{origin}': {
      put: {
        summary: 'Update approved office sequence with validation & versioning (PB-45)',
        tags: ['Workflow Routes'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'origin', in: 'path', required: true, schema: { type: 'string', enum: ['CESS', 'IDS'] } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/WorkflowRouteUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Route updated to new version; in-flight requests retain snapshot (Migration Rule)' },
          400: { description: 'Invalid sequence (must start/end with Secretary, no duplicate adjacent offices)' },
          403: { description: 'Forbidden: Only College Secretary can configure routes' },
        },
      },
    },
    '/api/notifications': {
      get: {
        summary: 'List in-system notifications with related request details (PB-06)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'unread', in: 'query', schema: { type: 'boolean' }, description: 'Filter unread only' },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } },
          { name: 'documentId', in: 'query', schema: { type: 'string' }, description: 'Filter by document ID' },
        ],
        responses: {
          200: { description: 'User notifications list with unreadCount and relatedRequest links' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/notifications/unread-count': {
      get: {
        summary: 'Get total unread in-system notifications count for navigation badge (PB-06)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Unread notifications count' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/notifications/{id}/read': {
      patch: {
        summary: 'Mark single notification as read (PB-06)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Notification marked as read' },
          403: { description: 'Forbidden: Cannot mark another user notification' },
          404: { description: 'Notification not found' },
        },
      },
    },
    '/api/notifications/mark-all-read': {
      post: {
        summary: 'Mark all unread notifications as read for current user (PB-06)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'All notifications marked as read' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/notifications/clear-read': {
      delete: {
        summary: 'Clear all read notifications from personal inbox (PB-06 PO Note)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'All read notifications cleared from inbox' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/notifications/{id}': {
      delete: {
        summary: 'Clear single notification from personal inbox (PB-06 PO Note)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Notification cleared from inbox' },
          403: { description: 'Forbidden: Cannot clear another user notification' },
          404: { description: 'Notification not found' },
        },
      },
    },
    '/api/notifications/preferences': {
      get: {
        summary: 'Get user notification delivery preferences (PB-05)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'User notification delivery preference' },
        },
      },
      put: {
        summary: 'Update notification delivery preferences (PB-05)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  preference: { type: 'string', enum: ['both', 'email_only', 'in_system_only'] },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Preference updated successfully' },
        },
      },
    },
    '/api/notifications/logs': {
      get: {
        summary: 'List all system emails and workflow notification audit logs (PB-42, PB-49 - Secretary only)',
        description: 'Secretary sees all system emails and only workflow notifications. Passwords, OTP codes, recovery tokens, and SMTP secrets are automatically redacted.',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['Sent', 'Failed', 'Pending'] } },
          { name: 'deliveryMethod', in: 'query', schema: { type: 'string', enum: ['Email', 'In_System', 'Both'] } },
          { name: 'notificationType', in: 'query', schema: { type: 'string', enum: ['Status_Update', 'Reminder_3_Days', 'Return_Alert', 'Reject_Alert', 'Release_Alert', 'Notice_Minutes_Alert'] } },
          { name: 'category', in: 'query', schema: { type: 'string', enum: ['all', 'workflow', 'system_email'] }, description: 'Filter by workflow notifications or system emails' },
          { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Search sanitized title, event, recipient, control number, or safe error details' },
          { name: 'documentId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'recipientId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'dateFrom', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'dateTo', in: 'query', schema: { type: 'string', format: 'date' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
        ],
        responses: {
          200: { description: 'Sanitized system email and workflow notification logs with full totals (total, sent, failed, pending)' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Only College Secretary may access notification audit logs' },
        },
      },
    },
    '/api/notifications/logs/{id}': {
      get: {
        summary: 'Inspect a single notification audit log entry with sanitized error details (PB-42 - Secretary only)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Single sanitized notification audit log entry' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden' },
          404: { description: 'Notification log entry not found' },
        },
      },
    },
    '/api/notifications/logs/{id}/retry': {
      post: {
        summary: 'Retry a failed email notification without corrupting request state (PB-42 / REQ-NOT-4 - Secretary only)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Retry executed; returns updated log state, retryAudit metadata, and safeError if delivery failed again' },
          400: { description: 'Cannot retry (already sent, in-system-only, or sensitive OTP email)' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Secretary only' },
          404: { description: 'Notification log entry not found' },
        },
      },
    },
    '/api/workflow/routes/history': {
      get: {
        summary: 'Get chronological audit log of route sequence modifications (PB-45)',
        tags: ['Workflow Routes'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Full history of route changes with reasons and actor details' },
        },
      },
    },
    '/api/directory': {
      get: {
        summary: 'Browse faculty, assigned subjects, and CESS/IDS directory (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'unit', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS', 'all'] } },
          { name: 'department', in: 'query', schema: { type: 'string' } },
          { name: 'subjectCode', in: 'query', schema: { type: 'string' } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Role-scoped directory distinguishing CESS and IDS units and permitted syllabi' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Unit filter outside role permissions' },
        },
      },
    },
    '/api/directory/faculty': {
      post: {
        summary: 'Create an approved faculty directory listing (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/FacultyListingUpsertRequest' } } },
        },
        responses: {
          201: { description: 'Approved faculty directory listing created with audit record' },
          400: { description: 'Validation error' },
          403: { description: 'Forbidden: Only College Secretary may manage approved directory listings' },
        },
      },
    },
    '/api/directory/faculty/{id}': {
      get: {
        summary: 'Get faculty member profile, assigned subjects, and permitted syllabi (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Faculty entry with role-verified syllabus visibility' },
          403: { description: 'Forbidden: Faculty belongs to an unauthorized unit' },
          404: { description: 'Faculty not found' },
        },
      },
      put: {
        summary: 'Update an approved faculty directory listing (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/FacultyListingUpsertRequest' } } },
        },
        responses: {
          200: { description: 'Approved faculty directory listing updated' },
          403: { description: 'Forbidden: Secretary only' },
          404: { description: 'Faculty directory listing not found' },
        },
      },
      delete: {
        summary: 'Remove a faculty listing from the approved directory (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Faculty listing removed from approved directory' },
          403: { description: 'Forbidden: Secretary only' },
          404: { description: 'Faculty directory listing not found' },
        },
      },
    },
    '/api/directory/subjects': {
      get: {
        summary: 'Browse subjects with CESS/IDS distinction and assigned faculty (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'unit', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS', 'all'] } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'List of subjects with assigned faculty and role-scoped syllabus status' },
          403: { description: 'Forbidden' },
        },
      },
      post: {
        summary: 'Create an approved subject directory listing (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SubjectListingCreateRequest' } } },
        },
        responses: {
          201: { description: 'Approved subject listing created' },
          403: { description: 'Forbidden: Secretary only' },
          409: { description: 'Subject already exists' },
        },
      },
    },
    '/api/directory/subjects/{code}': {
      get: {
        summary: 'Get subject details and assigned faculty (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Subject details with assigned faculty' },
          403: { description: 'Forbidden' },
          404: { description: 'Subject not found' },
        },
      },
      put: {
        summary: 'Update an approved subject listing or faculty assignment (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SubjectListingCreateRequest' } } },
        },
        responses: {
          200: { description: 'Approved subject listing updated' },
          403: { description: 'Forbidden: Secretary only' },
          404: { description: 'Subject listing not found' },
        },
      },
      delete: {
        summary: 'Remove a subject listing from the approved directory (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Subject listing removed' },
          403: { description: 'Forbidden: Secretary only' },
          404: { description: 'Subject listing not found' },
        },
      },
    },
    '/api/directory/syllabi': {
      get: {
        summary: 'List permitted syllabi for authenticated user (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Filtered list of syllabi visible to the caller' },
        },
      },
      post: {
        summary: 'Upload or replace syllabus with optional non-silent-overwrite guard and version archival (PB-38, PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['subjectCode'],
                properties: {
                  facultyId: { type: 'string' },
                  subjectCode: { type: 'string', example: 'EDUC 101' },
                  subjectName: { type: 'string' },
                  academicYear: { type: 'string', default: '2026-2027' },
                  semester: { type: 'string', default: '1st Semester' },
                  fileName: { type: 'string' },
                  fileUrl: { type: 'string' },
                  overwrite: { type: 'boolean', default: true, description: 'Set false to prevent overwriting an existing term syllabus (returns 409 Conflict).' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Syllabus saved (previous version archived when replaced)' },
          403: { description: 'Forbidden: Faculty may only manage own syllabi' },
          409: { description: 'Conflict: Existing syllabus protected when overwrite=false' },
        },
      },
    },
    '/api/directory/syllabi/{syllabusId}': {
      get: {
        summary: 'Open syllabus details with strict permission enforcement (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Syllabus metadata and file URL' },
          403: { description: 'Forbidden: Syllabus access denied for current role/unit/program' },
          404: { description: 'Syllabus not found' },
        },
      },
      put: {
        summary: 'Explicitly update an existing syllabus and archive previous version (PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/SyllabusUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Syllabus updated with version history preserved' },
          403: { description: 'Forbidden' },
          404: { description: 'Syllabus not found' },
        },
      },
      delete: {
        summary: 'Remove a syllabus (own faculty load or Secretary) (PB-38)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Syllabus removed' },
          403: { description: 'Forbidden' },
        },
      },
    },
    '/api/directory/syllabi/{syllabusId}/history': {
      get: {
        summary: 'Get traceable version history for a specific syllabus (PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Previous archived versions of the syllabus' },
          403: { description: 'Forbidden' },
          404: { description: 'Syllabus not found' },
        },
      },
    },
    '/api/directory/template': {
      get: {
        summary: 'Get current official CESS course syllabus template (PB-38, PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Current official syllabus template metadata and downloadUrl' } },
      },
      put: {
        summary: 'Replace official CESS course syllabus template and auto-publish faculty announcement (PB-40 - Secretary only)',
        description: 'Replaces the official syllabus template, increments template version history, leaves existing faculty syllabi untouched, and publishes an announcement.',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/OfficialTemplateUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Official template updated, traceable history recorded, and announcement published' },
          400: { description: 'Validation error (fileName required)' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
      post: {
        summary: 'Upload/replace official CESS course syllabus template (alias of PUT /api/directory/template, PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/OfficialTemplateUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Official template updated and announcement published' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/directory/template/download': {
      get: {
        summary: 'Download or resolve the current official syllabus template (PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'download', in: 'query', schema: { type: 'boolean', default: false }, description: 'Set true to stream file attachment response' },
        ],
        responses: {
          200: { description: 'Always resolves to the latest active official syllabus template' },
        },
      },
    },
    '/api/directory/template/history': {
      get: {
        summary: 'Get traceable version history of official syllabus template changes (PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Versioned history of official syllabus template updates' },
        },
      },
    },
    '/api/directory/announcements': {
      get: {
        summary: 'List published college/template announcements for directory users (PB-40)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'audience', in: 'query', schema: { type: 'string', enum: ['All', 'Faculty', 'Student'] } },
          { name: 'category', in: 'query', schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'List of published announcements (including automatic syllabus-template change notices)' },
        },
      },
      post: {
        summary: 'Publish a directory or syllabus announcement (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'content'],
                properties: {
                  title: { type: 'string' },
                  content: { type: 'string' },
                  targetAudience: { type: 'string', enum: ['All', 'Faculty', 'Student'], default: 'Faculty' },
                  category: { type: 'string', default: 'directory' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Announcement published' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/directory/announcements/{id}': {
      delete: {
        summary: 'Delete an announcement (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Announcement removed' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/directory/audit-logs': {
      get: {
        summary: 'Inspect traceable audit logs for template & approved directory listing changes (PB-40 - Secretary only)',
        tags: ['Faculty & Syllabus Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 100 } }],
        responses: {
          200: { description: 'Traceable directory and template change log' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/auth/users/{id}': {
      get: {
        summary: 'Inspect single user account, role, and whitelist verification state (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'User account and role details' },
          403: { description: 'Forbidden: Secretary only' },
          404: { description: 'User not found' },
        },
      },
      put: {
        summary: 'Update user profile, role, unit, or status with audit trail (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'User updated' },
          403: { description: 'Forbidden: Secretary only' },
          409: { description: 'Duplicate email conflict prevented' },
        },
      },
      patch: {
        summary: 'Partially update user profile, role, unit, or status with audit trail (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'User updated' },
          403: { description: 'Forbidden: Secretary only' },
          409: { description: 'Duplicate email conflict prevented' },
        },
      },
      delete: {
        summary: 'Permanently remove an unused/mistaken user account (Secretary only; blocks with 409 if user owns documents unless forceDeactivate=true)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'forceDeactivate', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: {
          200: { description: 'Account hard-deleted (or soft-deactivated when forceDeactivate=true)' },
          400: { description: 'Cannot delete own Secretary account' },
          403: { description: 'Forbidden: Secretary role required' },
          404: { description: 'User account not found' },
          409: { description: 'User has existing submitted documents in audit trail' },
        },
      },
    },
    '/api/auth/users/{id}/role': {
      patch: {
        summary: 'Update verified role assignment with session invalidation & audit log (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Role updated' },
          400: { description: 'Invalid role or self-demotion denied' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/auth/users/{id}/status': {
      patch: {
        summary: 'Activate or deactivate user account with session/office revocation & audit log (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Status updated' },
          400: { description: 'Invalid status or self-deactivation denied' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/auth/whitelist': {
      get: {
        summary: 'List approved institutional whitelist entries with optional term/search filters, sorting, and pagination (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'role', in: 'query', schema: { type: 'string' } },
          { name: 'unit', in: 'query', schema: { type: 'string', enum: ['all', 'CESS', 'IDS'] } },
          { name: 'term', in: 'query', schema: { type: 'string' }, description: 'Filter by academic term (alias: academicTerm)' },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest'] } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
        ],
        responses: { 200: { description: 'Approved whitelist list (including term & academicTerm) with optional pagination metadata' }, 403: { description: 'Forbidden' } },
      },
      post: {
        summary: 'Add single entry to approved whitelist with duplicate check (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        responses: { 201: { description: 'Whitelist entry created' }, 409: { description: 'Duplicate entry prevented' } },
      },
    },
    '/api/auth/pending': {
      get: {
        summary: 'List pending registration requests enriched with requestedRole & requestedRoleLabel (newest first by default)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest'] } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
        ],
        responses: { 200: { description: 'Pending registrations with requestedRole, requestedRoleLabel, and optional pagination metadata' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/auth/users': {
      get: {
        summary: 'List active user accounts with role/unit/status/search filters, newest-first sorting, and optional pagination (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'role', in: 'query', schema: { type: 'string' } },
          { name: 'unit', in: 'query', schema: { type: 'string', enum: ['all', 'CESS', 'IDS'] } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['all', 'active', 'inactive'] } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest'] } },
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
        ],
        responses: { 200: { description: 'Filtered user list (newest first by default) with total and optional pagination metadata' }, 403: { description: 'Forbidden' } },
      },
      post: {
        summary: 'Create a new verified user account directly (College Secretary only; auto-provisions Supabase Auth credentials)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        responses: {
          201: { description: 'User account created and activated' },
          400: { description: 'Validation error' },
          403: { description: 'Forbidden: Secretary only' },
          409: { description: 'Email already registered' },
        },
      },
    },
    '/api/auth/audit-logs': {
      get: {
        summary: 'Inspect traceable user, role, and whitelist audit logs (PB-43)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Chronological user/role/whitelist audit log' }, 403: { description: 'Forbidden' } },
      },
    },

    // --- HOMEPAGE & COLLEGE INFO (PB-47) ---
    '/api/homepage': {
      get: {
        summary: 'Get approved public homepage and college information & logos (PB-47 - Public)',
        description: 'Publicly accessible endpoint (SRS 3.13.2). Returns strictly approved college copy, active institutional logos, and public-audience announcements without exposing drafts or restricted data.',
        tags: ['Homepage & College Info'],
        responses: {
          200: { description: 'Approved institutional homepage information and active official logos' },
        },
      },
      put: {
        summary: 'Update homepage and college information (PB-47 - Secretary only)',
        tags: ['Homepage & College Info'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/HomepageInfoUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Homepage info updated (published or staged draft)' },
          400: { description: 'Validation error or unsafe URL rejected' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Only College Secretary may update homepage info' },
        },
      },
    },
    '/api/homepage/public': {
      get: {
        summary: 'Public alias for approved homepage and college information (PB-47)',
        tags: ['Homepage & College Info'],
        responses: {
          200: { description: 'Approved public homepage information' },
        },
      },
    },
    '/api/homepage/logos': {
      get: {
        summary: 'Get approved active institutional and college logos (PB-47 - Public)',
        tags: ['Homepage & College Info'],
        responses: {
          200: { description: 'Approved active university, college, and additional logos' },
        },
      },
      put: {
        summary: 'Update approved university and college logos (PB-47 - Secretary only)',
        tags: ['Homepage & College Info'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/HomepageLogosUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Institutional logos updated' },
          400: { description: 'Invalid or unsafe logo URL' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/homepage/manage': {
      get: {
        summary: 'View both approved homepage state and pending draft edits (PB-47 - Secretary only)',
        tags: ['Homepage & College Info'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Approved content, draft state, and change summary' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/homepage/publish': {
      post: {
        summary: 'Approve and publish staged homepage/logo draft to live public view (PB-47 - Secretary only)',
        tags: ['Homepage & College Info'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  reason: { type: 'string', example: 'Approved by Dean and College Secretary.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Staged draft approved and published live' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/homepage/history': {
      get: {
        summary: 'Inspect traceable homepage and logo revision history (PB-47 - Secretary only)',
        tags: ['Homepage & College Info'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } }],
        responses: {
          200: { description: 'Chronological list of homepage updates and publications' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },

    // --- AUTOMATED FOLLOW-UP RULES (PB-46) ---
    '/api/follow-up-rules': {
      get: {
        summary: 'Get active automated follow-up and pending reminder rule configuration (PB-46 - Secretary only)',
        tags: ['Automated Follow-Up Rules'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Active follow-up configuration rule with allowed statuses and origins' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Only College Secretary may configure automated follow-up rules' },
        },
      },
      put: {
        summary: 'Update reminder interval, cooldown, conditions, and notification targets (PB-46 - Secretary only)',
        tags: ['Automated Follow-Up Rules'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/FollowUpRuleUpdateRequest' } } },
        },
        responses: {
          200: { description: 'Follow-up rules updated and recorded in admin change history' },
          400: { description: 'Validation error (invalid interval, cooldown, statuses, or target settings)' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/follow-up-rules/history': {
      get: {
        summary: 'View automated follow-up rule configuration change history and run executions (PB-46 - Secretary only)',
        tags: ['Automated Follow-Up Rules'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } }],
        responses: {
          200: { description: 'Chronological rule configuration changes and recent evaluation runs' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/follow-up-rules/candidates': {
      get: {
        summary: 'Preview pending documents matching follow-up rule conditions (dry run) (PB-46 - Secretary only)',
        tags: ['Automated Follow-Up Rules'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'documentId', in: 'query', schema: { type: 'string', format: 'uuid' } },
          { name: 'asOf', in: 'query', schema: { type: 'string', format: 'date-time' } },
        ],
        responses: {
          200: { description: 'Dry-run evaluation showing eligible documents, targets, preferences, and duplicate blocks' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },
    '/api/follow-up-rules/run': {
      post: {
        summary: 'Evaluate overdue pending documents and dispatch reminders respecting preferences & duplicate cooldown (PB-46)',
        tags: ['Automated Follow-Up Rules'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: false,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/FollowUpRunRequest' } } },
        },
        responses: {
          200: { description: 'Evaluation summary with dispatched, duplicate-skipped, preference-routed, and failure counts' },
          401: { description: 'Unauthorized' },
          403: { description: 'Forbidden: Secretary only' },
        },
      },
    },

    // --- SECRETARY OVERVIEW, OVERDUE MONITOR, E-SIGNATURES, FILES & NOTICES ---
    '/api/documents/overview': {
      get: {
        summary: 'Get live Secretary Overview card counters, workflow map, and overdue/aging documents',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Live card counters (awaitingVerification, inOfficeReview, readyToRelease, returnedForRevision, disapprovedRejected, overdueCount, agingAndOverdueCount, idsHandoffCount, totalActive) and lists' },
          403: { description: 'Forbidden: Staff/Secretary only' },
        },
      },
    },
    '/api/documents/overdue': {
      get: {
        summary: 'List active documents that have exceeded standard processing days (Overdue) or reached aging threshold',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'origin', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS'] } },
          { name: 'office', in: 'query', schema: { type: 'string' } },
          { name: 'includeAging', in: 'query', schema: { type: 'boolean' } },
        ],
        responses: {
          200: { description: 'Overdue and aging documents sorted by severity and days overdue' },
        },
      },
    },
    '/api/documents/{id}/signatory': {
      get: {
        summary: 'Get Faculty Prepared-By signatory and detected/signed CESS official signatories (Sec. · Dept. Chair · Dean only)',
        description: 'Enforces full document RBAC. Scans submitted .docx attachments (or falls back to route steps) strictly for College Secretary, Department Chairperson, and College Dean slots, returning live signed/pending states, e-signature images, and PDF/image placement coordinates. Sets Cache-Control: private, no-store.',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Faculty preparedBy and CESS official signatory detection & e-signature state',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DocumentSignatoryResponse' },
              },
            },
          },
          403: { description: 'Forbidden: Caller not authorized to access this document' },
          404: { description: 'Document not found' },
        },
      },
    },
    '/api/documents/{id}/signatures': {
      get: {
        summary: 'List verified e-signatures attached to a document (including optional in-document placement coordinates)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Array of DocumentSignature records with SHA-256 hashes, preview URLs, and optional placement coordinates' } },
      },
      post: {
        summary: 'Apply or stamp an official e-signature (PNG/JPG/WEBP, <=5MB, or Account Settings saved signature) onto a document (Secretary/Reviewer)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  signature: { type: 'string', description: 'Base64 data:image/* string (PNG/JPEG/WEBP).' },
                  useSavedSignature: { type: 'boolean', description: 'When true, automatically uses the official\'s Account Settings signature_url.' },
                  actionType: { type: 'string', example: 'Signed' },
                  placement: { $ref: '#/components/schemas/SignaturePlacement' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'E-signature validated, stored, and recorded (with optional placement coordinates)' },
          400: { description: 'Invalid image signature or unsupported format' },
          403: { description: 'Forbidden: Only authorized Secretary or Reviewer may sign' },
        },
      },
    },
    '/api/documents/{id}/signatures/{signatureId}/preview': {
      get: {
        summary: 'Stream authorized e-signature image inline',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'signatureId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Inline PNG/JPEG/WEBP binary stream' } },
      },
    },
    '/api/documents/{id}/attachments/{attachmentId}/preview': {
      get: {
        summary: 'Stream authorized inline preview of document attachment (injects Faculty Prepared-By & signed Sec./Dept. Chair./Dean e-signatures into .docx previews)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
          {
            name: 'raw',
            in: 'query',
            schema: { type: 'boolean' },
            description: 'Set raw=true to stream binary .docx bytes with signatures permanently embedded in OOXML (used by Original Word Layout).',
          },
          {
            name: 'interactiveSign',
            in: 'query',
            schema: { type: 'string', enum: ['secretary', 'chairperson', 'dean'] },
            description: 'When matching the authenticated caller\'s permitted CESS official role, renders an interactive "Click to Sign Here" button inside their unsigned signatory cell in Clean Reader HTML.',
          },
        ],
        responses: {
          200: { description: 'Clean Reader HTML (for .docx) or binary stream with Cache-Control: private, no-store when personalized' },
          403: { description: 'Forbidden: Caller not authorized to access this document' },
          404: { description: 'Attachment or stored binary file not found' },
        },
      },
    },
    '/api/document-types/{id}/template/download': {
      get: {
        summary: 'Download uploaded blank form template binary (Alias: /api/documents/folders/{id}/template/download)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Binary template file attachment download' } },
      },
    },
    '/api/document-types/{id}/template/preview': {
      get: {
        summary: 'Preview uploaded blank form template inline (Alias: /api/documents/folders/{id}/template/preview)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Inline binary template preview stream' } },
      },
    },
    '/api/files/upload': {
      post: {
        summary: 'Upload a verified binary file (PDF/DOC/DOCX/JPG/PNG/WEBP, magic-byte checked) to private Supabase Storage',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        responses: {
          201: { description: 'File uploaded with storagePath, sha256, mimeType, sizeKb, and signedUrl' },
          400: { description: 'Unsupported or forged file format' },
          413: { description: 'File exceeds 20 MB limit' },
        },
      },
    },
    '/api/files/upload-url': {
      post: {
        summary: 'Generate a short-lived Supabase Storage signed upload URL for large files up to 20 MB',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        responses: { 201: { description: 'Signed upload URL and storagePath generated' } },
      },
    },
    '/api/notices': {
      get: {
        summary: 'List notices and announcements visible to the authenticated user (Alias: /api/announcements)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'kind', in: 'query', schema: { type: 'string', enum: ['notice', 'minutes'] } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['draft', 'published'] } },
          { name: 'audience', in: 'query', schema: { type: 'string', enum: ['all', 'students', 'faculty', 'reviewers', 'staff'] } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Audience-filtered notices with unreadCount and attachment download/preview URLs' } },
      },
      post: {
        summary: 'Create a draft or publish and deliver a notice/announcement with up to 10 file attachments (Secretary & College Dean)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        responses: {
          201: { description: 'Notice created with attachments[] and (if published) delivered via in-system notifications and email' },
          403: { description: 'Forbidden: Only College Secretary and College Dean may publish notices' },
        },
      },
    },
    '/api/notices/{id}': {
      get: {
        summary: 'Get a single notice/announcement with its attachments array',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Notice details with attachments[]' } },
      },
      put: {
        summary: 'Update a notice/announcement and add, remove, or replace attachments (Secretary & College Dean)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Updated notice with updated attachments[]' } },
      },
      delete: {
        summary: 'Delete a notice/announcement (Secretary & College Dean)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Notice deleted' } },
      },
    },
    '/api/notices/{id}/publish': {
      post: {
        summary: 'Publish a draft notice and deliver in-system & email alerts to the target audience (Secretary & College Dean)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Notice published and delivery metrics returned' } },
      },
    },
    '/api/notices/{id}/read': {
      post: {
        summary: 'Mark a notice or announcement as read and sync matching unread bell alerts in Notification_Log',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Notice marked read along with syncedNotificationsReadCount' } },
      },
    },
    '/api/notices/{id}/attachments': {
      post: {
        summary: 'Append one or more supporting file attachments to an existing notice (Secretary & College Dean, up to 10 total)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 201: { description: 'Attachments added and updated notice returned' } },
      },
    },
    '/api/notices/{id}/attachments/{attachmentId}': {
      delete: {
        summary: 'Remove a specific attachment from a notice (Secretary & College Dean)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Attachment removed and updated notice returned' } },
      },
    },
    '/api/notices/{id}/attachments/{attachmentId}/download': {
      get: {
        summary: 'Download a specific notice attachment binary file by attachmentId or index',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Binary file attachment stream' } },
      },
    },
    '/api/notices/{id}/attachments/{attachmentId}/preview': {
      get: {
        summary: 'Preview a specific notice attachment inline in browser (renders .docx as sanitized HTML)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: { 200: { description: 'Inline binary or HTML preview stream' } },
      },
    },
    '/api/notices/{id}/attachment/download': {
      get: {
        summary: 'Download primary notice attachment binary file (or specific file via ?attachmentId= / ?index=)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'query', schema: { type: 'string' } },
          { name: 'index', in: 'query', schema: { type: 'integer' } },
        ],
        responses: { 200: { description: 'Binary file attachment stream' } },
      },
    },
    '/api/notices/{id}/attachment/preview': {
      get: {
        summary: 'Preview primary notice attachment inline in browser (or specific file via ?attachmentId= / ?index=)',
        tags: ['Notifications & Email Logs'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'attachmentId', in: 'query', schema: { type: 'string' } },
          { name: 'index', in: 'query', schema: { type: 'integer' } },
        ],
        responses: { 200: { description: 'Inline binary or HTML preview stream' } },
      },
    },
    '/api/document-types/files': {
      post: {
        summary: 'Upload a folder template, syllabus template, or required form file to Supabase Storage (Vercel-safe, max 20 MB)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        responses: {
          201: { description: 'File stored with fileId, fileUrl, downloadUrl, previewUrl, and storagePath' },
          400: { description: 'Unsupported or forged file format' },
          403: { description: 'Forbidden: Secretary role required' },
        },
      },
    },
    '/api/document-types/files/{fileId}/download': {
      get: {
        summary: 'Download an uploaded template or required form binary file with audience/origin RBAC check',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'fileId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Binary file attachment stream' },
          403: { description: 'Forbidden: Audience or unit mismatch' },
          404: { description: 'File not found' },
        },
      },
    },
    '/api/document-types/files/{fileId}/preview': {
      get: {
        summary: 'Preview an uploaded template or required form file inline (converts .docx to sanitized HTML)',
        tags: ['Document Types'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'fileId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Inline HTML (for .docx) or binary (for PDF/image) preview' } },
      },
    },
    '/api/directory/template/preview': {
      get: {
        summary: 'Preview the official CESS course syllabus template inline (renders .docx as sanitized HTML)',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Rendered HTML preview (for .docx) or inline binary stream' } },
      },
    },
    '/api/directory/faculty/{id}/signatory': {
      get: {
        summary: 'Get a Faculty member\'s Account Settings signature & printed name for Prepared-By display (TOS, Class Records, Credentials, local Syllabi)',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Directory faculty ID or Faculty user UUID' }],
        responses: {
          200: {
            description: 'Faculty preparedBy signatory metadata (Cache-Control: private, no-store)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { preparedBy: { $ref: '#/components/schemas/PreparedBySignatory' } },
                },
              },
            },
          },
          403: { description: 'Forbidden: Unit access restricted' },
          404: { description: 'Faculty member not found' },
        },
      },
    },
    '/api/directory/syllabi/{syllabusId}/signatory': {
      get: {
        summary: 'Get the owning Faculty member\'s Account Settings signature & printed name for a specific course syllabus',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Owning faculty preparedBy signatory metadata (Cache-Control: private, no-store)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { preparedBy: { $ref: '#/components/schemas/PreparedBySignatory' } },
                },
              },
            },
          },
          403: { description: 'Forbidden: Syllabus RBAC denied' },
          404: { description: 'Syllabus not found' },
        },
      },
    },
    '/api/directory/syllabi/{syllabusId}/download': {
      get: {
        summary: 'Download a faculty course syllabus binary file (embeds Faculty Prepared-By signature into .docx downloads; enforces syllabus RBAC)',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Binary syllabus attachment stream (with embedded Prepared-By signature for .docx)' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
      },
    },
    '/api/directory/syllabi/{syllabusId}/preview': {
      get: {
        summary: 'Preview a faculty course syllabus inline (injects Faculty Prepared-By signature into .docx Clean Reader HTML or ?raw=true binary; enforces syllabus RBAC)',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'syllabusId', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'raw', in: 'query', schema: { type: 'boolean' }, description: 'Set raw=true to stream binary-signed .docx bytes.' },
        ],
        responses: { 200: { description: 'Inline HTML or binary preview stream (Cache-Control: private, no-store)' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
      },
    },

    // --- STUDENT CONSULTATIONS ---
    '/api/consultations/recipients': {
      get: {
        summary: 'List active non-student college personnel & faculty eligible to receive student consultation requests',
        tags: ['Consultations'],
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'Active non-student consultation recipients sorted alphabetically' },
          401: { description: 'Unauthorized' },
        },
      },
    },
    '/api/consultations': {
      get: {
        summary: 'List consultations scoped to the authenticated user (Students see own; Faculty/Reviewers see assigned; Secretary sees all by default or ?scope=assigned)',
        tags: ['Consultations'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['all', 'pending', 'responded', 'completed'] } },
          { name: 'scope', in: 'query', schema: { type: 'string', enum: ['all', 'assigned'] }, description: 'For College Secretary: defaults to all college consultations; pass assigned to view only consultations directly addressed to the Secretary.' },
        ],
        responses: {
          200: { description: 'Consultation list and status summary counters (pending, responded, completed, total, assignedToMeCount)' },
        },
      },
      post: {
        summary: 'Submit a new student consultation request (Active Students only) with in-system and email alert to recipient',
        tags: ['Consultations'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['assigneeId', 'purpose'],
                properties: {
                  assigneeId: { type: 'string', format: 'uuid' },
                  purpose: { type: 'string', minLength: 1, maxLength: 1500 },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Consultation created and recipient notified via Notification_Log and email' },
          400: { description: 'Invalid recipient or purpose' },
          403: { description: 'Forbidden: Only active student accounts can submit consultation requests' },
        },
      },
    },
    '/api/consultations/{id}': {
      get: {
        summary: 'Retrieve a single consultation request with response thread (student owner, assignee, or Secretary)',
        tags: ['Consultations'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Consultation detail' },
          403: { description: 'Forbidden' },
          404: { description: 'Not found' },
        },
      },
      patch: {
        summary: 'Respond to or complete a consultation request (alias of POST /api/consultations/{id}/respond)',
        tags: ['Consultations'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Consultation updated and student notified' },
          400: { description: 'Validation error or already completed' },
          403: { description: 'Forbidden' },
        },
      },
    },
    '/api/consultations/{id}/respond': {
      post: {
        summary: 'Append a response and update consultation status to responded or completed (Assigned recipient or Secretary)',
        tags: ['Consultations'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['message', 'status'],
                properties: {
                  message: { type: 'string', minLength: 1, maxLength: 1500 },
                  status: { type: 'string', enum: ['responded', 'completed'] },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Response appended and student notified via Notification_Log and email' },
          400: { description: 'Already completed or invalid status/message' },
          403: { description: 'Forbidden: Only assigned recipient or Secretary may respond' },
          404: { description: 'Consultation not found' },
        },
      },
    },

    // --- SERVICE FEEDBACK & EVALUATIONS ---
    '/api/service-feedback': {
      get: {
        summary: 'List unit-scoped service evaluations and satisfaction analytics (Alias: /api/feedback)',
        description: 'Secretary/OVCAA/VCAF/OVCSAS/Chancellor see CESS + IDS; Dean/Chairperson see CESS; IDS Principal sees IDS; Students/Faculty see only their own submitted evaluations.',
        tags: ['Service Feedback'],
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'service', in: 'query', schema: { type: 'string', enum: ['Document requests', 'Student consultations', 'Other college services'] } },
          { name: 'rating', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 5 } },
          { name: 'unit', in: 'query', schema: { type: 'string', enum: ['CESS', 'IDS'] } },
        ],
        responses: {
          200: { description: 'Aggregated count, averageRating, breakdownByRating, breakdownByService, otherServiceSpecifications, and feedback rows' },
        },
      },
      post: {
        summary: 'Submit a requester service evaluation (Active Students and Faculty only; requires otherServiceSpecification when service is Other college services)',
        tags: ['Service Feedback'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['service', 'rating'],
                properties: {
                  service: { type: 'string', enum: ['Document requests', 'Student consultations', 'Other college services'] },
                  otherService: { type: 'string', minLength: 1, maxLength: 150, description: 'Alias for otherServiceSpecification — required when service is "Other college services".' },
                  otherServiceSpecification: { type: 'string', minLength: 1, maxLength: 150, description: 'Required when service is "Other college services" (1 to 150 characters).' },
                  rating: { type: 'integer', minimum: 1, maximum: 5 },
                  comments: { type: 'string', maxLength: 1500 },
                  documentId: { type: 'string', format: 'uuid', description: 'Optional released/archived document ID owned by the requester (only for Document requests).' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Service feedback persisted with otherService, serviceDisplay, and ratingLabel' },
          400: { description: 'Validation error (e.g., OTHER_SERVICE_SPECIFICATION_REQUIRED)' },
          403: { description: 'Forbidden: Only active students and faculty may submit evaluations' },
          409: { description: 'Conflict: DUPLICATE_DOCUMENT_FEEDBACK — document already evaluated by requester' },
        },
      },
    },
    '/api/service-feedback/summary': {
      get: {
        summary: 'Get aggregated satisfaction metrics and breakdowns scoped to the authenticated user',
        tags: ['Service Feedback'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Satisfaction summary and breakdown' } },
      },
    },
    '/api/service-feedback/mine': {
      get: {
        summary: 'List the authenticated user’s own submitted service evaluations',
        tags: ['Service Feedback'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Requester’s own submitted feedback entries' } },
      },
    },
    '/api/faculty-profiles': {
      get: {
        summary: 'List unit-scoped faculty profiles (biography, specialties, education, accomplishments, subjects)',
        description: 'Returns saved faculty profiles visible within the authenticated user’s permitted academic unit(s). Credential metadata is included only for the profile owner, College Secretary, or unit reviewers.',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'List of faculty profiles' } },
      },
    },
    '/api/faculty-profiles/{ownerId}': {
      get: {
        summary: 'Retrieve a single faculty profile by owner user ID',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'ownerId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: { description: 'Faculty profile record' },
          403: { description: 'Forbidden: Academic unit access denied' },
          404: { description: 'Faculty profile not found' },
        },
      },
      put: {
        summary: 'Save or update a faculty profile (own profile for Faculty, or any faculty profile for College Secretary)',
        tags: ['Directory'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'ownerId', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'title'],
                properties: {
                  name: { type: 'string', maxLength: 100 },
                  title: { type: 'string', maxLength: 120 },
                  email: { type: 'string', maxLength: 160 },
                  specialties: { type: 'string', maxLength: 240 },
                  biography: { type: 'string', maxLength: 1500 },
                  education: { type: 'array', items: { type: 'object' } },
                  accomplishments: { type: 'array', items: { type: 'object' } },
                  subjects: { type: 'array', items: { type: 'object' } },
                  credentials: { type: 'array', items: { type: 'object' } },
                  version: { type: 'integer', minimum: 1 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Faculty profile persisted' },
          400: { description: 'Validation error (INVALID_FACULTY_PROFILE)' },
          403: { description: 'Forbidden: Only faculty (own profile) or College Secretary may save' },
        },
      },
    },
    '/api/auth/me/avatar': {
      patch: {
        summary: 'Update or clear the authenticated user’s own profile photo (avatar_url)',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  avatar_url: { type: 'string', nullable: true, description: 'Data image URL (PNG/JPEG/WEBP/GIF), HTTP(S) URL, /api/ path, or null to clear.' },
                  expectedUserId: { type: 'string', format: 'uuid', description: 'Optional multi-tab session guard; returns 409 ACCOUNT_SESSION_MISMATCH if mismatched.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Updated profile photo and user snapshot' },
          400: { description: 'Invalid media URL or payload exceeds size limit' },
          409: { description: 'Session changed to another account (ACCOUNT_SESSION_MISMATCH)' },
        },
      },
      put: {
        summary: 'Alias for PATCH /api/auth/me/avatar',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Updated profile photo and user snapshot' } },
      },
    },
    '/api/auth/me/signature': {
      patch: {
        summary: 'Update or clear the authenticated user’s own e-signature (signature_url)',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  signature_url: { type: 'string', nullable: true, description: 'Data image URL (PNG/JPEG/WEBP/GIF), HTTP(S) URL, /api/ path, or null to clear.' },
                  expectedUserId: { type: 'string', format: 'uuid', description: 'Optional multi-tab session guard; returns 409 ACCOUNT_SESSION_MISMATCH if mismatched.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Updated e-signature and user snapshot' },
          400: { description: 'Invalid media URL or payload exceeds size limit' },
          409: { description: 'Session changed to another account (ACCOUNT_SESSION_MISMATCH)' },
        },
      },
      put: {
        summary: 'Alias for PATCH /api/auth/me/signature',
        tags: ['Auth'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Updated e-signature and user snapshot' } },
      },
    },
    '/api/documents/archive-folder': {
      post: {
        summary: 'Bulk-archive all non-archived documents inside selected document-type folder(s) (Secretary or Dean)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  typeIds: { type: 'array', items: { type: 'string' } },
                  folderIds: { type: 'array', items: { type: 'string' } },
                  origin: { type: 'string', enum: ['CESS', 'IDS'] },
                  fiscalYears: { type: 'array', items: { type: 'string' } },
                  fiscalYearMode: { type: 'string', enum: ['auto', 'current'] },
                  archivedAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Matching documents archived with immutable history entries' },
          400: { description: 'Missing typeIds/folderIds or invalid origin' },
          403: { description: 'Forbidden: Only College Secretary or College Dean may archive folders' },
        },
      },
    },
    '/api/documents/{id}/approve': {
      post: {
        summary: 'Approve a document assigned to the caller\'s reviewing office (Dept. Chairperson, College Dean, OVCAF, OVCSAS, Chancellor; supports inline or saved Account Settings e-signature)',
        tags: ['Reviewers'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  remarks: { type: 'string' },
                  targetOffice: { type: 'string', description: 'Optional next office when routing to higher approval.' },
                  signatureMethod: { type: 'string', enum: ['wet', 'electronic'] },
                  signatureImage: { type: 'string', description: 'Optional base64 data:image/* e-signature.' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Approval recorded with updated document and signatures list' },
          403: { description: 'Forbidden: Not currently assigned to caller\'s office' },
        },
      },
    },
    '/api/documents/{id}/defer': {
      post: {
        summary: 'Defer a document with required reason (assigned reviewing office)',
        tags: ['Reviewers'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['reason'],
                properties: { reason: { type: 'string' }, remarks: { type: 'string' } },
              },
            },
          },
        },
        responses: { 200: { description: 'Document deferred' }, 400: { description: 'Reason required' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/documents/{id}/reopen': {
      post: {
        summary: 'Reopen a rejected document through the approved reopen path (College Secretary or College Dean)',
        tags: ['Documents'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Document reopened' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/documents/{id}/ready': {
      post: {
        summary: 'Mark an approved document ready for release (College Secretary only; supports optional e-signature)',
        tags: ['Secretary Workstation'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  remarks: { type: 'string' },
                  signatureMethod: { type: 'string', enum: ['wet', 'electronic'] },
                  signatureImage: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Document marked Ready for Release with updated signatures' }, 403: { description: 'Forbidden: Secretary only' } },
      },
    },
    '/api/documents/{id}/release': {
      post: {
        summary: 'Record final document release to requester (College Secretary only; supports optional e-signature)',
        tags: ['Secretary Workstation'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['receivedBy'],
                properties: {
                  receivedBy: { type: 'string', example: 'Juan Dela Cruz' },
                  signatureMethod: { type: 'string', enum: ['wet', 'electronic'] },
                  signatureImage: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Document released with updated signatures and releaseInfo' }, 403: { description: 'Forbidden: Secretary only' } },
      },
    },
    '/api/auth/registration-options': {
      get: {
        summary: 'Get allowed roles, origins, and department options for account registration (Public)',
        tags: ['Auth & RBAC'],
        responses: { 200: { description: 'Registration catalog of roles, units, and departments' } },
      },
    },
    '/api/auth/forgot-password': {
      post: {
        summary: 'Request a password reset email token (Public; alias: /api/auth/password-reset/request)',
        tags: ['Auth & RBAC'],
        responses: { 200: { description: 'Reset link sent if account exists' } },
      },
    },
    '/api/auth/reset-password': {
      post: {
        summary: 'Confirm password reset using reset token (Public; alias: /api/auth/password-reset/confirm)',
        tags: ['Auth & RBAC'],
        responses: { 200: { description: 'Password updated' }, 400: { description: 'Invalid or expired token' } },
      },
    },
    '/api/auth/change-password': {
      post: {
        summary: 'Change authenticated user\'s password (alias: PUT /api/auth/password)',
        tags: ['Auth & RBAC'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Password changed' }, 400: { description: 'Invalid current password or policy violation' } },
      },
    },
    '/api/auth/directory': {
      get: {
        summary: 'List non-sensitive active user directory profiles for authenticated UI lookups',
        tags: ['Auth & RBAC'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Active user directory profiles' } },
      },
    },
    '/api/auth/security-logs': {
      get: {
        summary: 'Inspect authentication and security audit logs (College Secretary only)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Security audit logs' }, 403: { description: 'Forbidden: Secretary only' } },
      },
    },
    '/api/auth/pending/{id}/approve': {
      post: {
        summary: 'Approve and activate a pending registration request (College Secretary only)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Registration approved and account activated' }, 403: { description: 'Forbidden' }, 404: { description: 'Pending request not found' } },
      },
    },
    '/api/auth/pending/{id}/reject': {
      post: {
        summary: 'Reject a pending registration request with reason (College Secretary only)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Registration rejected' }, 403: { description: 'Forbidden' }, 404: { description: 'Pending request not found' } },
      },
    },
    '/api/auth/whitelist/import': {
      post: {
        summary: 'Bulk-import official institutional whitelist entries (College Secretary only; alias: /api/auth/masterlist/import)',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Import summary with added/updated/skipped counts' }, 403: { description: 'Forbidden' } },
      },
    },
    '/api/auth/whitelist/{id}': {
      delete: {
        summary: 'Remove a whitelist entry (College Secretary only; alias: /api/auth/masterlist/{id})',
        tags: ['User & Role Management'],
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Whitelist entry deleted' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
      },
    },
    '/api/notifications/readiness': {
      get: {
        summary: 'Check email/in-system notification channel readiness status (College Secretary only)',
        tags: ['Notifications'],
        security: [{ bearerAuth: [] }],
        responses: { 200: { description: 'Notification transport readiness summary' }, 403: { description: 'Forbidden' } },
      },
    },
  },
};

module.exports = swaggerSpec;
