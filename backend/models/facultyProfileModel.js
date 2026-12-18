const crypto = require('crypto');
const supabase = require('../config/database');

const TABLE = 'faculty_profile';
const PROFILE_ENTRY_LIMIT = 20;
const CREDENTIAL_CATEGORIES = ['Degree', 'License', 'Certificate', 'Award', 'Other'];
const CREDENTIAL_FORMATS = ['application/pdf', 'image/png', 'image/jpeg'];
const YEAR_REGEX = /^(19|20|21)\d{2}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// In-memory fallback / pre-migration overlay store keyed by owner user_id
const fallbackProfiles = new Map();

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function isMissingTableOrColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    /relation .* does not exist/i.test(msg) ||
    /column .* does not exist/i.test(msg) ||
    /could not find .* in the schema cache/i.test(msg)
  );
}

function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /column .* does not exist/i.test(msg) ||
    /could not find the .* column/i.test(msg)
  );
}

function sanitizeUrl(url) {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed || /^docuflow-file:/i.test(trimmed)) return undefined;
  return trimmed;
}

function validateAndSanitizeEntries(rawList, groupLabel) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    throw createHttpError(`${groupLabel} must be an array.`, 400, 'INVALID_FACULTY_PROFILE');
  }
  if (rawList.length > PROFILE_ENTRY_LIMIT) {
    throw createHttpError(
      `Keep at most ${PROFILE_ENTRY_LIMIT} ${groupLabel} entries.`,
      400,
      'INVALID_FACULTY_PROFILE'
    );
  }
  return rawList.map((entry, idx) => {
    const title = String(entry?.title ?? '').trim();
    const institution = String(entry?.institution ?? '').trim();
    const year = String(entry?.year ?? '').trim();
    if (!title || title.length > 140) {
      throw createHttpError(
        `Each ${groupLabel} entry requires a title of 1 to 140 characters.`,
        400,
        'INVALID_FACULTY_PROFILE'
      );
    }
    if (institution.length > 140) {
      throw createHttpError(
        `Each ${groupLabel} institution must be 140 characters or fewer.`,
        400,
        'INVALID_FACULTY_PROFILE'
      );
    }
    if (year && !YEAR_REGEX.test(year)) {
      throw createHttpError(
        `Enter a four-digit year (e.g. 2026) for ${groupLabel} entries.`,
        400,
        'INVALID_FACULTY_PROFILE'
      );
    }
    return {
      id: String(entry?.id || `${groupLabel}-${idx + 1}-${crypto.randomUUID().slice(0, 8)}`),
      title,
      institution,
      year,
    };
  });
}

function validateAndSanitizeSubjects(rawList) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    throw createHttpError('subjects must be an array.', 400, 'INVALID_FACULTY_PROFILE');
  }
  if (rawList.length > 50) {
    throw createHttpError('Keep at most 50 profile subjects.', 400, 'INVALID_FACULTY_PROFILE');
  }
  return rawList.map((subj, idx) => {
    const code = String(subj?.code ?? '').trim().toUpperCase();
    const title = String(subj?.title ?? '').trim();
    if (!code || code.length > 30) {
      throw createHttpError(
        'Each subject requires a course code of 1 to 30 characters (e.g. EDUC 101).',
        400,
        'INVALID_FACULTY_PROFILE'
      );
    }
    if (!title || title.length > 160) {
      throw createHttpError(
        'Each subject requires a course title of 1 to 160 characters.',
        400,
        'INVALID_FACULTY_PROFILE'
      );
    }
    const clean = {
      id: String(subj?.id || `sub-${idx}-${code}`),
      code,
      title,
    };
    const semester = String(subj?.semester ?? '').trim();
    const academicYear = String(subj?.academicYear ?? '').trim();
    const syllabusFile = String(subj?.syllabusFile ?? '').trim();
    const syllabusUrl = sanitizeUrl(subj?.syllabusUrl);
    if (semester) clean.semester = semester.slice(0, 60);
    if (academicYear) clean.academicYear = academicYear.slice(0, 40);
    if (syllabusFile) clean.syllabusFile = syllabusFile.slice(0, 255);
    if (syllabusUrl) clean.syllabusUrl = syllabusUrl.slice(0, 500);
    return clean;
  });
}

function validateAndSanitizeCredentials(rawList) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    throw createHttpError('credentials must be an array.', 400, 'INVALID_FACULTY_PROFILE');
  }
  if (rawList.length > PROFILE_ENTRY_LIMIT) {
    throw createHttpError(
      `Keep at most ${PROFILE_ENTRY_LIMIT} credentials.`,
      400,
      'INVALID_FACULTY_PROFILE'
    );
  }
  return rawList.map((cred, idx) => {
    const title = String(cred?.title ?? '').trim();
    const category = CREDENTIAL_CATEGORIES.includes(cred?.category) ? cred.category : 'Other';
    const fileName = String(cred?.fileName ?? '').trim();
    const format = CREDENTIAL_FORMATS.includes(cred?.format) ? cred.format : 'application/pdf';
    if (!title || title.length > 140) {
      throw createHttpError(
        'Each credential requires a title of 1 to 140 characters.',
        400,
        'INVALID_FACULTY_PROFILE'
      );
    }
    return {
      id: String(cred?.id || `cred-${idx + 1}-${crypto.randomUUID().slice(0, 8)}`),
      title,
      category,
      fileName: fileName.slice(0, 255),
      format,
      uploadedAt: cred?.uploadedAt ? String(cred.uploadedAt) : new Date().toISOString(),
    };
  });
}

function validateProfilePayload(input = {}, fallbackUser = null) {
  const name = String(input.name ?? fallbackUser?.name ?? '').trim();
  const title = String(input.title ?? fallbackUser?.position ?? '').trim();
  const email = String(input.email ?? fallbackUser?.email ?? '').trim();
  const specialties = String(input.specialties ?? '').trim();
  const biography = String(input.biography ?? '').trim();

  if (!name || name.length > 100) {
    throw createHttpError('Enter a name of up to 100 characters.', 400, 'INVALID_FACULTY_PROFILE');
  }
  if (!title || title.length > 120) {
    throw createHttpError(
      'Enter a professional title of up to 120 characters.',
      400,
      'INVALID_FACULTY_PROFILE'
    );
  }
  if (email && (email.length > 160 || !EMAIL_REGEX.test(email))) {
    throw createHttpError('Enter a valid email address.', 400, 'INVALID_FACULTY_PROFILE');
  }
  if (specialties.length > 240) {
    throw createHttpError('Specialties must be 240 characters or fewer.', 400, 'INVALID_FACULTY_PROFILE');
  }
  if (biography.length > 1500) {
    throw createHttpError('Biography must be 1,500 characters or fewer.', 400, 'INVALID_FACULTY_PROFILE');
  }

  const education = validateAndSanitizeEntries(input.education, 'education');
  const accomplishments = validateAndSanitizeEntries(input.accomplishments, 'accomplishments');
  const subjects = validateAndSanitizeSubjects(input.subjects);
  const credentials = validateAndSanitizeCredentials(input.credentials);

  const parsedVersion = Number(input.version);
  const version =
    Number.isInteger(parsedVersion) && parsedVersion >= 1 ? parsedVersion : null;

  return {
    name,
    title,
    email,
    specialties,
    biography,
    education,
    accomplishments,
    subjects,
    credentials,
    version,
  };
}

function hasRichProfileData(row) {
  if (!row) return false;
  return Boolean(
    row.display_name ||
      row.professional_title ||
      row.contact_email ||
      row.specialties ||
      row.biography ||
      (Array.isArray(row.education) && row.education.length > 0) ||
      (Array.isArray(row.accomplishments) && row.accomplishments.length > 0) ||
      (Array.isArray(row.profile_subjects) && row.profile_subjects.length > 0) ||
      (Array.isArray(row.credentials_meta) && row.credentials_meta.length > 0) ||
      Number(row.profile_version) > 0
  );
}

function normalizeProfileRow(row, user = null) {
  if (!row) return null;
  const ownerId = row.user_id || row.ownerId || user?.id;
  if (!ownerId) return null;

  const cleanSubjects = Array.isArray(row.profile_subjects ?? row.subjects)
    ? (row.profile_subjects ?? row.subjects).map((s) => {
        const sanitized = { ...s };
        if (sanitized.syllabusUrl && /^docuflow-file:/i.test(String(sanitized.syllabusUrl))) {
          delete sanitized.syllabusUrl;
        }
        return sanitized;
      })
    : [];

  return {
    ownerId,
    name: String(row.display_name || row.name || user?.name || '').trim(),
    title: String(row.professional_title || row.title || user?.position || 'Faculty').trim(),
    email: String(row.contact_email || row.email || user?.email || '').trim(),
    specialties: String(row.specialties || '').trim(),
    biography: String(row.biography || '').trim(),
    education: Array.isArray(row.education) ? row.education : [],
    accomplishments: Array.isArray(row.accomplishments) ? row.accomplishments : [],
    subjects: cleanSubjects,
    credentials: Array.isArray(row.credentials_meta ?? row.credentials)
      ? (row.credentials_meta ?? row.credentials).map(({ file: _file, ...meta }) => meta)
      : [],
    version: Number(row.profile_version ?? row.version) || 1,
    updatedAt: row.updated_at || row.updatedAt || new Date().toISOString(),
  };
}

const FacultyProfileModel = {
  _resetFallbackStore() {
    fallbackProfiles.clear();
  },

  validateProfilePayload,

  async findAll(usersById = new Map()) {
    const merged = new Map();

    try {
      const { data, error } = await supabase
        .from(TABLE)
        .select('*')
        .order('updated_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        for (const row of data) {
          if (!hasRichProfileData(row)) continue;
          const normalized = normalizeProfileRow(row, usersById.get(row.user_id));
          if (normalized) {
            merged.set(normalized.ownerId, normalized);
          }
        }
      } else if (error && !isMissingTableOrColumnError(error)) {
        throw error;
      }
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) throw err;
    }

    for (const [ownerId, fallback] of fallbackProfiles.entries()) {
      const existing = merged.get(ownerId);
      const fallbackMs = new Date(fallback.updatedAt || 0).getTime();
      const existingMs = new Date(existing?.updatedAt || 0).getTime();
      if (!existing || fallbackMs >= existingMs) {
        merged.set(ownerId, normalizeProfileRow(fallback, usersById.get(ownerId)));
      }
    }

    return Array.from(merged.values()).sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''))
    );
  },

  async findByOwnerId(ownerId, user = null) {
    if (!ownerId) return null;
    let dbProfile = null;

    try {
      const { data, error } = await supabase
        .from(TABLE)
        .select('*')
        .eq('user_id', ownerId)
        .maybeSingle();

      if (!error && data && hasRichProfileData(data)) {
        dbProfile = normalizeProfileRow(data, user);
      } else if (error && !isMissingTableOrColumnError(error)) {
        throw error;
      }
    } catch (err) {
      if (!isMissingTableOrColumnError(err)) throw err;
    }

    const fallback = fallbackProfiles.get(ownerId);
    if (fallback) {
      const fallbackMs = new Date(fallback.updatedAt || 0).getTime();
      const dbMs = new Date(dbProfile?.updatedAt || 0).getTime();
      if (!dbProfile || fallbackMs >= dbMs) {
        return normalizeProfileRow(fallback, user);
      }
    }

    return dbProfile;
  },

  async upsert(ownerId, input = {}, ownerUser = null) {
    if (!ownerId) {
      throw createHttpError('ownerId is required.', 400, 'INVALID_FACULTY_PROFILE');
    }

    const clean = validateProfilePayload(input, ownerUser);
    const existing = await this.findByOwnerId(ownerId, ownerUser).catch(() => null);
    const nextVersion = clean.version || (existing?.version || 0) + 1;
    const nowIso = new Date().toISOString();

    const dbPayload = {
      user_id: ownerId,
      display_name: clean.name,
      professional_title: clean.title,
      contact_email: clean.email,
      specialties: clean.specialties,
      biography: clean.biography,
      education: clean.education,
      accomplishments: clean.accomplishments,
      profile_subjects: clean.subjects,
      credentials_meta: clean.credentials,
      profile_version: nextVersion,
      updated_at: nowIso,
    };

    try {
      const { data, error } = await supabase
        .from(TABLE)
        .upsert(dbPayload, { onConflict: 'user_id' })
        .select('*')
        .single();

      if (!error && data) {
        const normalized = normalizeProfileRow(data, ownerUser);
        fallbackProfiles.delete(ownerId);
        return normalized;
      }

      if (error && isMissingColumnError(error)) {
        // Pre-migration database: persist biography onto existing faculty_profile row + keep full JSON overlay in memory
        try {
          await supabase
            .from(TABLE)
            .upsert(
              {
                user_id: ownerId,
                biography: clean.biography,
                updated_at: nowIso,
              },
              { onConflict: 'user_id' }
            );
        } catch {
          // Best-effort biography write; full profile remains preserved in fallback overlay
        }

        const fallbackRow = normalizeProfileRow(dbPayload, ownerUser);
        fallbackProfiles.set(ownerId, fallbackRow);
        return fallbackRow;
      }

      if (error && isMissingTableOrColumnError(error)) {
        const fallbackRow = normalizeProfileRow(dbPayload, ownerUser);
        fallbackProfiles.set(ownerId, fallbackRow);
        return fallbackRow;
      }

      if (error) throw error;
    } catch (err) {
      if (isMissingTableOrColumnError(err)) {
        const fallbackRow = normalizeProfileRow(dbPayload, ownerUser);
        fallbackProfiles.set(ownerId, fallbackRow);
        return fallbackRow;
      }
      throw err;
    }

    const fallbackRow = normalizeProfileRow(dbPayload, ownerUser);
    fallbackProfiles.set(ownerId, fallbackRow);
    return fallbackRow;
  },
};

module.exports = FacultyProfileModel;
