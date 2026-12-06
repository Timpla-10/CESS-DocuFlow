const FacultyProfileModel = require('../models/facultyProfileModel');
const UserModel = require('../models/userModel');
const {
  ROLES,
  REVIEWER_ROLES,
  canViewDirectoryUnit,
} = require('../utils/roles');

function canViewCredentialMetadata(viewer, ownerId, ownerUnit) {
  if (!viewer || !viewer.active) return false;
  if (viewer.id === ownerId) return true;
  if (viewer.role === ROLES.SECRETARY) return true;
  return REVIEWER_ROLES.includes(viewer.role) && canViewDirectoryUnit(viewer, ownerUnit);
}

function sanitizeProfileForViewer(profile, viewer, ownerUser) {
  const ownerUnit = ownerUser?.origin || 'CESS';
  const allowCredentials = canViewCredentialMetadata(viewer, profile.ownerId, ownerUnit);
  return {
    ...profile,
    department: ownerUser?.department || undefined,
    origin: ownerUnit,
    credentials: allowCredentials ? profile.credentials || [] : [],
  };
}

const FacultyProfileController = {
  /**
   * GET /api/faculty-profiles
   * Returns saved faculty profiles visible within the authenticated viewer's permitted academic unit(s).
   */
  async listProfiles(req, res, next) {
    try {
      const users = await UserModel.findAll({ lite: true }).catch(() => []);
      const usersById = new Map(users.map((u) => [u.id, u]));
      const allProfiles = await FacultyProfileModel.findAll(usersById);

      const visible = allProfiles
        .filter((profile) => {
          const owner = usersById.get(profile.ownerId);
          if (owner) {
            if (!owner.active) return false;
            if (owner.role !== ROLES.FACULTY) return false;
            return canViewDirectoryUnit(req.user, owner.origin || 'CESS');
          }
          return true;
        })
        .map((profile) => sanitizeProfileForViewer(profile, req.user, usersById.get(profile.ownerId)));

      res.json({
        count: visible.length,
        profiles: visible,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/faculty-profiles/:ownerId
   * Returns a single saved faculty profile if visible to the viewer.
   */
  async getProfile(req, res, next) {
    try {
      const { ownerId } = req.params;
      const owner = await UserModel.findById(ownerId).catch(() => null);
      if (owner) {
        if (!owner.active || owner.role !== ROLES.FACULTY) {
          return res.status(404).json({ error: 'Faculty profile not found.' });
        }
        if (!canViewDirectoryUnit(req.user, owner.origin || 'CESS')) {
          return res.status(403).json({
            error: 'Forbidden: You do not have permission to view this faculty profile.',
          });
        }
      }

      const profile = await FacultyProfileModel.findByOwnerId(ownerId, owner);
      if (!profile) {
        return res.status(404).json({ error: 'Faculty profile not found.' });
      }

      res.json({
        profile: sanitizeProfileForViewer(profile, req.user, owner),
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /api/faculty-profiles/:ownerId
   * Allows a faculty member to save their own profile (or College Secretary to update a faculty profile).
   */
  async saveProfile(req, res, next) {
    try {
      const { ownerId } = req.params;
      const isSelfFaculty = req.user.role === ROLES.FACULTY && req.user.id === ownerId;
      const isSecretary = req.user.role === ROLES.SECRETARY;

      if (!isSelfFaculty && !isSecretary) {
        return res.status(403).json({
          error: 'Forbidden: Only a faculty member (for their own profile) or the College Secretary may update a faculty profile.',
        });
      }

      const owner =
        ownerId === req.user.id
          ? req.user
          : await UserModel.findById(ownerId).catch(() => null);

      if (owner && owner.role !== ROLES.FACULTY) {
        return res.status(400).json({
          error: 'Target account is not a faculty member.',
        });
      }

      const saved = await FacultyProfileModel.upsert(ownerId, req.body || {}, owner);
      res.json({
        message: 'Faculty profile saved.',
        profile: sanitizeProfileForViewer(saved, req.user, owner),
      });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = FacultyProfileController;
