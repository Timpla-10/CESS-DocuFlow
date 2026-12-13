const express = require('express');
const router = express.Router();
const AuthController = require('../controllers/authController');
const { verifyUser, requireRole } = require('../middleware/authMiddleware');
const { ROLES } = require('../utils/roles');

// Public endpoints: Password Policy, Registration Roles/Units, Login, University Google Login, Registration, and Password Reset (PB-03)
router.get('/password-policy', AuthController.getPasswordPolicy);
router.get('/roles', AuthController.getRegistrationRoles);
router.get('/registration-options', AuthController.getRegistrationRoles);
router.post('/login', AuthController.login);
router.post('/google', AuthController.loginGoogle);
router.post('/register', AuthController.register);
router.post('/forgot-password', AuthController.requestPasswordReset);
router.post('/password-reset/request', AuthController.requestPasswordReset);
router.post('/reset-password', AuthController.confirmPasswordReset);
router.post('/password-reset/confirm', AuthController.confirmPasswordReset);

// Authenticated endpoints: Verify current role & profile, self-service avatar/signature, and Change Password (PB-03)
router.post('/logout', verifyUser, AuthController.logout);
router.get('/me', verifyUser, AuthController.me);
router.patch('/me/avatar', verifyUser, AuthController.updateMyAvatar);
router.put('/me/avatar', verifyUser, AuthController.updateMyAvatar);
router.patch('/me/signature', verifyUser, AuthController.updateMySignature);
router.put('/me/signature', verifyUser, AuthController.updateMySignature);
router.get('/directory', verifyUser, AuthController.getDirectory);
router.post('/change-password', verifyUser, AuthController.changePassword);
router.put('/password', verifyUser, AuthController.changePassword);

// Secretary (System Admin) restricted endpoints for Whitelist, Admin Verification, User/Role Management & Audit Logs
router.get('/security-logs', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getSecurityLogs);
router.get('/audit-logs', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getUserManagementAuditLogs);
router.get('/whitelist', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getWhitelist);
router.post('/whitelist', verifyUser, requireRole(ROLES.SECRETARY), AuthController.addWhitelistEntry);
router.post('/whitelist/import', verifyUser, requireRole(ROLES.SECRETARY), AuthController.importWhitelist);
router.delete('/whitelist/:id', verifyUser, requireRole(ROLES.SECRETARY), AuthController.deleteWhitelist);

// Official Masterlist endpoints (synchronized with /whitelist)
router.get('/masterlist', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getWhitelist);
router.post('/masterlist', verifyUser, requireRole(ROLES.SECRETARY), AuthController.addWhitelistEntry);
router.post('/masterlist/import', verifyUser, requireRole(ROLES.SECRETARY), AuthController.importWhitelist);
router.post('/masterlist/scan', verifyUser, requireRole(ROLES.SECRETARY), AuthController.scanMasterlist);
router.delete('/masterlist/:id', verifyUser, requireRole(ROLES.SECRETARY), AuthController.deleteWhitelist);

router.get('/pending', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getPendingRegistrations);
router.post('/pending/:id/approve', verifyUser, requireRole(ROLES.SECRETARY), AuthController.approveRegistration);
router.post('/pending/:id/reject', verifyUser, requireRole(ROLES.SECRETARY), AuthController.rejectRegistration);

router.get('/users/audit-logs', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getUserManagementAuditLogs);
router.get('/users', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getAllUsers);
router.get('/users/:id', verifyUser, requireRole(ROLES.SECRETARY), AuthController.getUserById);
router.post('/users', verifyUser, requireRole(ROLES.SECRETARY), AuthController.saveUser);
router.put('/users/:id', verifyUser, requireRole(ROLES.SECRETARY), AuthController.updateUser);
router.patch('/users/:id', verifyUser, requireRole(ROLES.SECRETARY), AuthController.updateUser);
router.patch('/users/:id/role', verifyUser, requireRole(ROLES.SECRETARY), AuthController.updateUserRole);
router.patch('/users/:id/status', verifyUser, requireRole(ROLES.SECRETARY), AuthController.updateUserStatus);
router.delete('/users/:id', verifyUser, requireRole(ROLES.SECRETARY), AuthController.deleteUser);

module.exports = router;
